import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as faceapi from '@vladmandic/face-api';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Camera, AlertCircle, UserCheck, Users, Volume2, Shield, LogOut, 
  CheckCircle, Activity, Clock, History, Download, Keyboard, 
  Bot, Info, Zap, ShieldAlert, FileJson
} from 'lucide-react';
import { auth, db } from './lib/firebase';
import { onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut } from 'firebase/auth';
import { doc, setDoc, getDoc, collection, addDoc, updateDoc } from 'firebase/firestore';
import { cn } from './lib/utils';

// --- Types ---
interface Violation {
  type: string;
  timestamp: Date;
  description: string;
}

interface MonitoringState {
  faceDetected: boolean;
  multipleFaces: boolean;
  noFace: boolean;
  soundDetected: boolean;
  suspiciousMovement: boolean;
  lastAlert: string | null;
}

// --- Components ---

const Login = ({ onLogin }: { onLogin: (user: any) => void }) => {
  const handleGoogleLogin = async () => {
    const provider = new GoogleAuthProvider();
    try {
      const result = await signInWithPopup(auth, provider);
      const user = result.user;
      
      const userRef = doc(db, 'users', user.uid);
      const userSnap = await getDoc(userRef);
      
      if (!userSnap.exists()) {
        await setDoc(userRef, {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          role: 'student',
          createdAt: new Date().toISOString()
        });
      }
      onLogin(user);
    } catch (error) {
      console.error("Login failed:", error);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0a0a0a] relative overflow-hidden">
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-900/20 blur-[120px] rounded-full" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-indigo-900/20 blur-[120px] rounded-full" />
        <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/carbon-fibre.png')] opacity-10" />
      </div>

      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="z-10 bg-white/5 backdrop-blur-xl border border-white/10 p-8 rounded-3xl w-full max-w-md shadow-2xl"
      >
        <div className="flex flex-col items-center text-center space-y-6">
          <div className="p-4 bg-blue-600 rounded-2xl shadow-lg shadow-blue-600/20">
            <Shield className="w-10 h-10 text-white" />
          </div>
          <div className="space-y-2">
            <h1 className="text-3xl font-bold text-white tracking-tight">ProctorGuard AI</h1>
            <p className="text-gray-400 text-sm">Secure Online Examination Monitoring</p>
          </div>
          
          <button
            onClick={handleGoogleLogin}
            className="w-full flex items-center justify-center space-x-3 bg-white text-black font-semibold py-4 rounded-xl hover:bg-gray-100 transition-all active:scale-95"
          >
            <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-5 h-5" alt="Google" />
            <span>Sign in with Google</span>
          </button>
          
          <p className="text-xs text-gray-500">
            By signing in, you agree to our terms of academic integrity.
          </p>
        </div>
      </motion.div>
    </div>
  );
};

const MonitoringDashboard = ({ user }: { user: any }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [monitoring, setMonitoring] = useState<MonitoringState>({
    faceDetected: false,
    multipleFaces: false,
    noFace: true,
    soundDetected: false,
    suspiciousMovement: false,
    lastAlert: null
  });
  const [violations, setViolations] = useState<Violation[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const [duration, setDuration] = useState(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const lastFacePos = useRef<{ x: number, y: number } | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 's') {
        if (!sessionActive) startExam();
      }
      if (e.altKey && e.key === 'e') {
        if (sessionActive) endExam();
      }
      if (e.altKey && e.key === 'x') {
        exportLogs();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sessionActive, sessionId, violations]);

  // Timer for session duration
  useEffect(() => {
    let interval: any;
    if (sessionActive) {
      interval = setInterval(() => setDuration(d => d + 1), 1000);
    }
    return () => clearInterval(interval);
  }, [sessionActive]);

  // Load Face API Models
  useEffect(() => {
    const loadModels = async () => {
      const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      ]);
      setModelsLoaded(true);
    };
    loadModels();
  }, []);

  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isCameraStarting, setIsCameraStarting] = useState(false);

  const logViolation = useCallback(async (type: string, description: string) => {
    const newViolation = { type, timestamp: new Date(), description };
    setViolations(prev => [newViolation, ...prev].slice(0, 50));
    
    if (sessionId) {
      try {
        const sessionRef = doc(db, 'sessions', sessionId);
        const sessionSnap = await getDoc(sessionRef);
        if (sessionSnap.exists()) {
          const currentFlags = sessionSnap.data().flags || [];
          await updateDoc(sessionRef, {
            flags: [...currentFlags, { ...newViolation, timestamp: new Date().toISOString() }]
          });
        }
      } catch (e) {
        console.error("Failed to log violation to DB:", e);
      }
    }
  }, [sessionId]);

  // Start Video & Audio
  useEffect(() => {
    if (!modelsLoaded) return;

    let stream: MediaStream | null = null;
    
    const getMediaWithTimeout = async (constraints: MediaStreamConstraints, timeoutMs: number = 8000) => {
      const timeoutPromise = new Promise<never>((_, reject) => 
        setTimeout(() => reject(new Error("Camera request timed out.")), timeoutMs)
      );
      return Promise.race([
        navigator.mediaDevices.getUserMedia(constraints),
        timeoutPromise
      ]);
    };

    const startVideo = async () => {
      if (isCameraStarting) return;
      setIsCameraStarting(true);
      setMediaError(null);
      
      try {
        stream = await getMediaWithTimeout({ video: true, audio: true });
      } catch (err: any) {
        try {
          stream = await getMediaWithTimeout({ video: true }, 5000);
        } catch (videoErr: any) {
          setMediaError("Could not access camera.");
          setIsCameraStarting(false);
          return;
        }
      }

      if (videoRef.current && stream) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play().then(() => setIsCameraStarting(false)).catch(() => setIsCameraStarting(false));
        };
      }
      
      if (stream && stream.getAudioTracks().length > 0) {
        setupAudio(stream);
        setupAudioRecording(stream);
      }
    };

    const timer = setTimeout(startVideo, 500);
    return () => {
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      audioContextRef.current?.close();
    };
  }, [modelsLoaded]);

  const setupAudio = (stream: MediaStream) => {
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    audioContextRef.current = audioContext;
    analyserRef.current = analyser;

    const checkAudio = () => {
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
      setAudioLevel(average);
      
      if (average > 40 && sessionActive) { 
        setMonitoring(prev => ({ ...prev, soundDetected: true }));
        logViolation("Audio Alert", "Unusual background noise detected.");
      } else {
        setMonitoring(prev => ({ ...prev, soundDetected: false }));
      }
      requestAnimationFrame(checkAudio);
    };
    checkAudio();
  };

  const setupAudioRecording = (stream: MediaStream) => {
    const mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunksRef.current.push(e.data);
    };
    mediaRecorderRef.current = mediaRecorder;
  };

  const startExam = async () => {
    try {
      const sessionRef = await addDoc(collection(db, 'sessions'), {
        studentUid: user.uid,
        studentEmail: user.email,
        status: 'active',
        startTime: new Date().toISOString(),
        flags: []
      });
      setSessionId(sessionRef.id);
      setSessionActive(true);
      setDuration(0);
      setViolations([]);
      if (mediaRecorderRef.current) mediaRecorderRef.current.start();
    } catch (e) {
      console.error("Failed to start session:", e);
    }
  };

  const endExam = async () => {
    if (!sessionId) return;
    try {
      const sessionRef = doc(db, 'sessions', sessionId);
      await updateDoc(sessionRef, {
        status: 'completed',
        endTime: new Date().toISOString(),
        durationSeconds: duration
      });
      setSessionActive(false);
      setSessionId(null);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    } catch (e) {
      console.error("Failed to end session:", e);
    }
  };

  const exportLogs = () => {
    const data = JSON.stringify({
      user: user.email,
      sessionId,
      duration: formatTime(duration),
      violations: violations.map(v => ({ ...v, timestamp: v.timestamp.toISOString() }))
    }, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `proctor-logs-${sessionId || 'session'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Face Detection Loop
  useEffect(() => {
    if (!modelsLoaded || !videoRef.current) return;

    const detect = async () => {
      if (!videoRef.current || videoRef.current.paused || videoRef.current.ended) return;

      const detections = await faceapi.detectAllFaces(
        videoRef.current,
        new faceapi.TinyFaceDetectorOptions()
      );

      const canvas = canvasRef.current;
      if (canvas && videoRef.current) {
        const displaySize = { width: videoRef.current.videoWidth, height: videoRef.current.videoHeight };
        faceapi.matchDimensions(canvas, displaySize);
        const resizedDetections = faceapi.resizeResults(detections, displaySize);
        
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          resizedDetections.forEach(detection => {
            const { x, y, width, height } = detection.box;
            ctx.strokeStyle = '#22c55e';
            ctx.lineWidth = 4;
            ctx.strokeRect(x, y, width, height);
            
            // Movement detection
            if (lastFacePos.current && sessionActive) {
              const dx = Math.abs(x - lastFacePos.current.x);
              const dy = Math.abs(y - lastFacePos.current.y);
              if (dx > 50 || dy > 50) {
                setMonitoring(prev => ({ ...prev, suspiciousMovement: true }));
                logViolation("Movement Alert", "Suspicious rapid movement detected.");
              } else {
                setMonitoring(prev => ({ ...prev, suspiciousMovement: false }));
              }
            }
            lastFacePos.current = { x, y };
          });
        }

        const noFace = detections.length === 0;
        const multiFace = detections.length > 1;

        if (sessionActive) {
          if (noFace) logViolation("No Face", "Candidate face not visible.");
          if (multiFace) logViolation("Multiple Faces", "More than one person detected.");
        }

        setMonitoring(prev => ({
          ...prev,
          faceDetected: detections.length === 1,
          multipleFaces: multiFace,
          noFace: noFace,
          lastAlert: multiFace ? "Multiple faces detected!" : noFace ? "No face detected!" : prev.lastAlert
        }));
      }

      setTimeout(detect, 200);
    };

    videoRef.current.onplay = () => detect();
  }, [modelsLoaded, sessionActive, logViolation]);

  const formatTime = (s: number) => {
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const isViolating = monitoring.multipleFaces || monitoring.noFace || monitoring.suspiciousMovement;

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white p-6">
      <header className="max-w-7xl mx-auto flex justify-between items-center mb-8">
        <div className="flex items-center space-x-3">
          <div className="p-2 bg-blue-600 rounded-lg shadow-lg shadow-blue-600/20">
            <Shield className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold tracking-tight">ProctorGuard AI</h2>
        </div>
        <div className="flex items-center space-x-6">
          {!sessionActive ? (
            <button 
              onClick={startExam}
              className="px-6 py-2 bg-green-600 hover:bg-green-700 rounded-xl font-bold transition-all shadow-lg shadow-green-600/20 flex items-center space-x-2"
            >
              <Activity className="w-4 h-4" />
              <span>Start Exam</span>
            </button>
          ) : (
            <button 
              onClick={endExam}
              className="px-6 py-2 bg-red-600 hover:bg-red-700 rounded-xl font-bold transition-all shadow-lg shadow-red-600/20 flex items-center space-x-2"
            >
              <CheckCircle className="w-4 h-4" />
              <span>Finish Exam</span>
            </button>
          )}
          <div className="flex items-center space-x-4 border-l border-white/10 pl-6">
            <div className="text-right hidden sm:block">
              <p className="text-sm font-medium">{user.displayName}</p>
              <p className="text-xs text-gray-400">{user.email}</p>
            </div>
            <button onClick={() => signOut(auth)} className="p-2 hover:bg-white/10 rounded-full transition-colors">
              <LogOut className="w-5 h-5 text-gray-400" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          <div className="relative aspect-video bg-black rounded-3xl overflow-hidden border border-white/10 shadow-2xl group">
            {!modelsLoaded && !mediaError && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-20">
                <div className="flex flex-col items-center space-y-4">
                  <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
                  <p className="text-blue-400 font-medium">Initializing AI Models...</p>
                </div>
              </div>
            )}

            {mediaError && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90 z-30 p-8 text-center">
                <div className="max-w-xs space-y-6">
                  <div className="mx-auto w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center">
                    <AlertCircle className="w-8 h-8 text-red-500" />
                  </div>
                  <h4 className="text-lg font-bold text-white">Camera Access Error</h4>
                  <p className="text-sm text-gray-400">{mediaError}</p>
                  <button onClick={() => window.location.reload()} className="w-full py-3 bg-white text-black font-bold rounded-xl">Retry Connection</button>
                </div>
              </div>
            )}
            
            <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover" />
            <canvas ref={canvasRef} className="absolute top-0 left-0 w-full h-full pointer-events-none" />

            {/* Bot Animation Overlay */}
            <div className="absolute bottom-6 right-6 z-20">
              <motion.div 
                animate={{ 
                  y: [0, -5, 0],
                  scale: isViolating ? 1.1 : 1
                }}
                transition={{ repeat: Infinity, duration: 2 }}
                className={cn(
                  "p-3 rounded-2xl backdrop-blur-xl border shadow-2xl flex items-center space-x-3 transition-colors duration-500",
                  isViolating ? "bg-red-500/20 border-red-500/50" : "bg-blue-500/20 border-blue-500/50"
                )}
              >
                <div className={cn(
                  "p-2 rounded-xl transition-colors",
                  isViolating ? "bg-red-500" : "bg-blue-500"
                )}>
                  <Bot className="w-5 h-5 text-white" />
                </div>
                <div className="pr-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest opacity-60">AI Assistant</p>
                  <p className="text-xs font-medium">
                    {isViolating ? "Warning: Violation Detected" : "Status: Monitoring Clear"}
                  </p>
                </div>
              </motion.div>
            </div>

            <div className="absolute top-6 left-6 flex flex-wrap gap-3">
              <div className={cn(
                "px-4 py-2 rounded-full backdrop-blur-md border flex items-center space-x-2 transition-all",
                monitoring.faceDetected ? "bg-green-500/20 border-green-500/50 text-green-400" : "bg-red-500/20 border-red-500/50 text-red-400"
              )}>
                {monitoring.faceDetected ? <UserCheck className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                <span className="text-xs font-bold uppercase tracking-wider">{monitoring.faceDetected ? "Face Verified" : "Verification Failed"}</span>
              </div>
              
              {monitoring.soundDetected && (
                <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="px-4 py-2 bg-yellow-500/20 border border-yellow-500/50 text-yellow-400 rounded-full backdrop-blur-md flex items-center space-x-2">
                  <Volume2 className="w-4 h-4 animate-pulse" />
                  <span className="text-xs font-bold uppercase tracking-wider">Audio Alert</span>
                </motion.div>
              )}

              {monitoring.suspiciousMovement && (
                <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="px-4 py-2 bg-purple-500/20 border border-purple-500/50 text-purple-400 rounded-full backdrop-blur-md flex items-center space-x-2">
                  <Activity className="w-4 h-4 animate-bounce" />
                  <span className="text-xs font-bold uppercase tracking-wider">Movement Alert</span>
                </motion.div>
              )}
            </div>

            {!sessionActive && (
              <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-10">
                <div className="text-center space-y-4">
                  <div className="w-16 h-16 bg-blue-600/20 rounded-full flex items-center justify-center mx-auto border border-blue-500/50">
                    <Shield className="w-8 h-8 text-blue-500" />
                  </div>
                  <h3 className="text-xl font-bold">Ready to Begin?</h3>
                  <p className="text-gray-400 text-sm max-w-xs">Click "Start Exam" to begin monitoring and access your test content.</p>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="bg-white/5 border border-white/10 p-4 rounded-2xl flex items-center space-x-4">
              <div className="p-2 bg-blue-500/10 rounded-lg"><Clock className="w-5 h-5 text-blue-500" /></div>
              <div>
                <p className="text-gray-400 text-[10px] uppercase font-bold">Duration</p>
                <p className="text-lg font-mono">{formatTime(duration)}</p>
              </div>
            </div>
            <div className="bg-white/5 border border-white/10 p-4 rounded-2xl flex items-center space-x-4">
              <div className="p-2 bg-green-500/10 rounded-lg"><Shield className="w-5 h-5 text-green-500" /></div>
              <div>
                <p className="text-gray-400 text-[10px] uppercase font-bold">Integrity</p>
                <p className="text-lg font-mono text-green-400">{Math.max(0, 100 - violations.length * 5)}%</p>
              </div>
            </div>
            <div className="bg-white/5 border border-white/10 p-4 rounded-2xl flex items-center space-x-4">
              <div className="p-2 bg-blue-500/10 rounded-lg"><Volume2 className="w-5 h-5 text-blue-500" /></div>
              <div className="flex-1">
                <p className="text-gray-400 text-[10px] uppercase font-bold">Audio Level</p>
                <div className="h-1.5 bg-white/10 rounded-full mt-1 overflow-hidden">
                  <motion.div className="h-full bg-blue-500" animate={{ width: `${Math.min(audioLevel * 2, 100)}%` }} />
                </div>
              </div>
            </div>
          </div>

          {/* Workflow Tips & Shortcuts */}
          <div className="bg-white/5 border border-white/10 p-6 rounded-3xl grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <h4 className="text-sm font-bold flex items-center space-x-2">
                <Zap className="w-4 h-4 text-yellow-500" />
                <span>Workflow Tips</span>
              </h4>
              <ul className="space-y-2">
                <li className="text-xs text-gray-400 flex items-start space-x-2">
                  <div className="w-1 h-1 bg-blue-500 rounded-full mt-1.5 shrink-0" />
                  <span>Ensure your face is centered and well-lit for optimal detection.</span>
                </li>
                <li className="text-xs text-gray-400 flex items-start space-x-2">
                  <div className="w-1 h-1 bg-blue-500 rounded-full mt-1.5 shrink-0" />
                  <span>Minimize background noise to avoid audio integrity flags.</span>
                </li>
                <li className="text-xs text-gray-400 flex items-start space-x-2">
                  <div className="w-1 h-1 bg-blue-500 rounded-full mt-1.5 shrink-0" />
                  <span>Use the export feature to save your session logs after finishing.</span>
                </li>
              </ul>
            </div>
            <div className="space-y-4">
              <h4 className="text-sm font-bold flex items-center space-x-2">
                <Keyboard className="w-4 h-4 text-blue-500" />
                <span>Keyboard Shortcuts</span>
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 bg-white/5 rounded-lg border border-white/5 flex justify-between items-center">
                  <span className="text-[10px] text-gray-400 uppercase">Start Exam</span>
                  <kbd className="text-[10px] bg-white/10 px-1.5 py-0.5 rounded">Alt+S</kbd>
                </div>
                <div className="p-2 bg-white/5 rounded-lg border border-white/5 flex justify-between items-center">
                  <span className="text-[10px] text-gray-400 uppercase">End Exam</span>
                  <kbd className="text-[10px] bg-white/10 px-1.5 py-0.5 rounded">Alt+E</kbd>
                </div>
                <div className="p-2 bg-white/5 rounded-lg border border-white/5 flex justify-between items-center">
                  <span className="text-[10px] text-gray-400 uppercase">Export Logs</span>
                  <kbd className="text-[10px] bg-white/10 px-1.5 py-0.5 rounded">Alt+X</kbd>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="bg-white/5 border border-white/10 rounded-3xl p-6 flex flex-col h-full max-h-[700px]">
            <div className="flex justify-between items-center mb-6">
              <h3 className="text-lg font-bold flex items-center space-x-2">
                <History className="w-5 h-5 text-blue-500" />
                <span>Integrity Logs</span>
              </h3>
              <button 
                onClick={exportLogs}
                className="p-2 hover:bg-white/10 rounded-lg transition-colors group relative"
                title="Export Logs"
              >
                <Download className="w-4 h-4 text-gray-400 group-hover:text-white" />
              </button>
            </div>
            
            <div className="space-y-3 overflow-y-auto pr-2 custom-scrollbar flex-1">
              <AnimatePresence mode="popLayout">
                {violations.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 text-center space-y-4 opacity-50">
                    <UserCheck className="w-12 h-12 text-green-500" />
                    <p className="text-sm">No violations logged</p>
                  </div>
                ) : (
                  violations.map((v, i) => (
                    <motion.div
                      key={i}
                      initial={{ x: 20, opacity: 0 }}
                      animate={{ x: 0, opacity: 1 }}
                      className="p-3 bg-white/5 border border-white/10 rounded-xl space-y-1"
                    >
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold text-red-500 uppercase tracking-widest">{v.type}</span>
                        <span className="text-[10px] text-gray-500">{v.timestamp.toLocaleTimeString()}</span>
                      </div>
                      <p className="text-xs text-gray-300">{v.description}</p>
                    </motion.div>
                  ))
                )}
              </AnimatePresence>
            </div>

            {/* Quick Actions Footer */}
            <div className="mt-6 pt-6 border-t border-white/10 grid grid-cols-2 gap-3">
              <button className="flex flex-col items-center justify-center p-3 bg-white/5 rounded-2xl hover:bg-white/10 transition-colors border border-white/5">
                <FileJson className="w-5 h-5 text-blue-400 mb-1" />
                <span className="text-[10px] uppercase font-bold text-gray-400">JSON Report</span>
              </button>
              <button className="flex flex-col items-center justify-center p-3 bg-white/5 rounded-2xl hover:bg-white/10 transition-colors border border-white/5">
                <ShieldAlert className="w-5 h-5 text-red-400 mb-1" />
                <span className="text-[10px] uppercase font-bold text-gray-400">Flag Session</span>
              </button>
            </div>
          </div>
        </div>
      </main>

      <AnimatePresence>
        {sessionActive && isViolating && (
          <motion.div initial={{ opacity: 0, scale: 0.9, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.9, y: 20 }} className="fixed bottom-10 left-1/2 -translate-x-1/2 z-50 w-full max-w-md px-4">
            <div className="bg-red-600 text-white p-4 rounded-2xl shadow-2xl flex items-center space-x-4 border border-white/20">
              <div className="bg-white/20 p-2 rounded-xl"><AlertCircle className="w-6 h-6" /></div>
              <div>
                <p className="font-bold">Security Violation</p>
                <p className="text-sm opacity-90">{monitoring.lastAlert}</p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setUser(user);
      setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  if (loading) return <div className="min-h-screen bg-[#0a0a0a] flex items-center justify-center"><div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" /></div>;

  return user ? <MonitoringDashboard user={user} /> : <Login onLogin={setUser} />;
}
