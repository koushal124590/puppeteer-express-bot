import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getDatabase, ref, set, push, onValue, onChildAdded, remove } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyCqeh0KJOuVfc4rmGwXqkTH94OJn664xNo",
    authDomain: "remote-13595.firebaseapp.com",
    databaseURL: "https://remote-13595-default-rtdb.firebaseio.com",
    projectId: "remote-13595",
    storageBucket: "remote-13595.firebasestorage.app",
    messagingSenderId: "1062950379455",
    appId: "1:1062950379455:web:86e473c5f97c251a0acb0a"
};
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

const configuration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
        { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
        { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" }
    ]
};

// UI Elements
const viewLanding = document.getElementById('landing-page');
const viewSession = document.getElementById('session-page');
const btnJoin = document.getElementById('btn-join');
const btnLeave = document.getElementById('btn-leave');
const inputJoinCode = document.getElementById('join-code');
const displayCode = document.getElementById('display-code');
const loadingOverlay = document.getElementById('loading-overlay');
const videoOverlay = document.getElementById('video-overlay');
const remoteVideo = document.getElementById('remote-video');
const roleBadge = document.getElementById('role-badge');
const errorDisplay = document.getElementById('landing-error');
const btnCopy = document.getElementById('btn-copy');
const connectionStatus = document.getElementById('connection-status');

let peerConnection;
let dataChannel;
let currentSessionCode = null;
let roomRef = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 3;
let connectionTimeout = null;
let videoCheckInterval = null;
let isConnecting = false;

// Helpers
function showView(view) {
    viewLanding.classList.remove('active');
    viewSession.classList.remove('active');
    view.classList.add('active');
}

function showError(msg) {
    errorDisplay.textContent = msg;
    errorDisplay.classList.add('visible');
    setTimeout(() => {
        errorDisplay.textContent = '';
        errorDisplay.classList.remove('visible');
    }, 4000);
}

function updateStatus(text, type = 'info') {
    if (!connectionStatus) return;
    connectionStatus.textContent = text;
    connectionStatus.className = 'connection-status ' + type;
}

function cleanupConnection() {
    if (connectionTimeout) {
        clearTimeout(connectionTimeout);
        connectionTimeout = null;
    }
    if (videoCheckInterval) {
        clearInterval(videoCheckInterval);
        videoCheckInterval = null;
    }
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    dataChannel = null;
    isConnecting = false;
}

// -----------------------------------------------------
// Guest Join Logic
// -----------------------------------------------------
btnJoin.addEventListener('click', async () => {
    const code = inputJoinCode.value.trim();
    if (code.length !== 6) {
        showError('Please enter a valid 6-digit code.');
        return;
    }

    if (isConnecting) return;
    isConnecting = true;
    reconnectAttempts = 0;

    loadingOverlay.classList.remove('hidden');

    roomRef = ref(db, `rooms/${code}`);

    // Setup UI for waiting
    currentSessionCode = code;
    displayCode.textContent = code;
    roleBadge.textContent = 'VIEWING';
    roleBadge.style.background = '#ec4899';
    videoOverlay.classList.remove('hidden');
    videoOverlay.textContent = 'Waiting for host to start...';
    showView(viewSession);
    updateStatus('Waiting for host...', 'connecting');

    // Listen continuously for the room to be created
    let isConnectingToRoom = false;
    const unsubscribe = onValue(roomRef, async (snapshot) => {
        const roomData = snapshot.val();
        
        // If room doesn't exist yet, or offer isn't ready, just keep waiting
        if (!roomData || !roomData.offer) {
            console.log("Waiting for host to create room/offer...");
            return;
        }

        // Room is ready! If we haven't started connecting yet, do it now
        if (!isConnectingToRoom) {
            isConnectingToRoom = true;
            console.log("Host is ready! Connecting...");
            
            // Stop listening to the main room ref so we don't trigger this again
            unsubscribe();
            
            videoOverlay.textContent = 'Connecting to host...';
            updateStatus('Connecting...', 'connecting');

            startWebRTCConnection(roomData).catch(err => {
                console.error("WebRTC connection failed:", err);
                handleConnectionFailure();
            });
        }
    });
});

// Allow pressing Enter to join
inputJoinCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        btnJoin.click();
    }
});

async function startWebRTCConnection(roomData) {
    cleanupConnection();
    isConnecting = true;

    peerConnection = new RTCPeerConnection(configuration);

    peerConnection.onicecandidate = event => {
        if (event.candidate) {
            try {
                const calleeCandidatesRef = ref(db, `rooms/${currentSessionCode}/calleeCandidates`);
                push(calleeCandidatesRef, event.candidate.toJSON());
            } catch(e) {
                console.warn('Failed to push ICE candidate:', e);
            }
        }
    };

    // --- BLACK SCREEN FIX 1: Robust track/stream handling ---
    peerConnection.ontrack = event => {
        console.log("Track received:", event.track.kind, "readyState:", event.track.readyState);
        const stream = event.streams[0];

        if (!stream) {
            console.error("No stream in ontrack event");
            return;
        }

        // Always set srcObject (even if already set — handles track replacement)
        remoteVideo.srcObject = stream;

        // Monitor track ending (host stops sharing)
        event.track.onended = () => {
            console.warn("Remote track ended");
            videoOverlay.classList.remove('hidden');
            videoOverlay.textContent = 'Connecting...';
            updateStatus('Connecting...', 'connecting');
        };

        // Monitor track muting
        event.track.onmute = () => {
            console.warn("Remote track muted");
            updateStatus('Stream paused', 'connecting');
        };

        event.track.onunmute = () => {
            console.log("Remote track unmuted");
            updateStatus('Connected', 'connected');
            videoOverlay.classList.add('hidden');
        };

        // --- BLACK SCREEN FIX 2: Multiple play strategies ---
        const tryPlay = async () => {
            try {
                await remoteVideo.play();
                console.log("Video playing successfully");
            } catch (e) {
                console.warn("Auto-play failed, trying muted:", e.message);
                remoteVideo.muted = true;
                try {
                    await remoteVideo.play();
                } catch (e2) {
                    console.error("Even muted play failed:", e2.message);
                }
            }
        };

        remoteVideo.onloadedmetadata = () => {
            console.log("Video metadata loaded. Resolution:", remoteVideo.videoWidth, "x", remoteVideo.videoHeight);
            if (remoteVideo.videoWidth > 0 && remoteVideo.videoHeight > 0) {
                videoOverlay.classList.add('hidden');
                updateStatus('Connected', 'connected');
                tryPlay();
            }
        };

        // --- BLACK SCREEN FIX 3: Fallback play with increasing delays ---
        tryPlay(); // Immediate attempt
        setTimeout(tryPlay, 500);
        setTimeout(tryPlay, 1500);
        setTimeout(tryPlay, 3000);
    };

    // --- Bulletproof ICE state monitoring ---
    peerConnection.oniceconnectionstatechange = () => {
        if (!peerConnection) return;
        const state = peerConnection.iceConnectionState;
        console.log("ICE Connection State:", state);

        // Clear any previous timeout
        if (connectionTimeout) {
            clearTimeout(connectionTimeout);
            connectionTimeout = null;
        }

        switch (state) {
            case 'checking':
                updateStatus('Connecting...', 'connecting');
                break;
            case 'connected':
                updateStatus('Connected', 'connected');
                reconnectAttempts = 0;
                startVideoHealthCheck();
                // Give video a moment, then hide overlay
                setTimeout(() => {
                    if (remoteVideo.videoWidth > 0) {
                        videoOverlay.classList.add('hidden');
                    }
                }, 1000);
                break;
            case 'completed':
                updateStatus('Connected', 'connected');
                reconnectAttempts = 0;
                break;
            case 'disconnected':
                updateStatus('Connecting...', 'connecting');
                // ICE can recover on its own — wait 15 seconds before assuming failure
                connectionTimeout = setTimeout(() => {
                    if (peerConnection && peerConnection.iceConnectionState === 'disconnected') {
                        handleConnectionFailure();
                    }
                }, 15000);
                break;
            case 'failed':
                handleConnectionFailure();
                break;
            case 'closed':
                break;
        }
    };

    peerConnection.onconnectionstatechange = () => {
        if (!peerConnection) return;
        console.log("Connection State:", peerConnection.connectionState);
        if (peerConnection.connectionState === 'failed') {
            handleConnectionFailure();
        }
    };

    peerConnection.ondatachannel = event => {
        dataChannel = event.channel;
        dataChannel.onopen = () => console.log("Data channel open");
        dataChannel.onclose = () => console.log("Data channel closed");
        dataChannel.onerror = (e) => console.warn("Data channel error:", e);
    };

    let remoteDescriptionSet = false;
    let candidateQueue = [];

    // Listen for caller ICE candidates
    onChildAdded(ref(db, `rooms/${currentSessionCode}/callerCandidates`), async snapshot => {
        try {
            const data = snapshot.val();
            if (data) {
                if (remoteDescriptionSet && peerConnection && peerConnection.signalingState !== 'closed') {
                    await peerConnection.addIceCandidate(new RTCIceCandidate(data));
                } else {
                    candidateQueue.push(data);
                }
            }
        } catch (e) {
            console.warn('Error adding ICE candidate:', e);
        }
    });

    if (roomData.offer) {
        // Clear old signaling data before connecting (enables reconnection with same code)
        await remove(ref(db, `rooms/${currentSessionCode}/answer`));
        await remove(ref(db, `rooms/${currentSessionCode}/calleeCandidates`));

        // Small delay to let host detect cleanup and prepare new offer if needed
        await new Promise(r => setTimeout(r, 500));

        // Re-fetch the room data to get the latest offer (host may have created a new one)
        const freshSnapshot = await new Promise(resolve => {
            onValue(ref(db, `rooms/${currentSessionCode}`), resolve, { onlyOnce: true });
        });
        const freshData = freshSnapshot.val();
        
        if (!freshData || !freshData.offer) {
            console.warn("Room expired during reconnection");
            return;
        }

        await peerConnection.setRemoteDescription(new RTCSessionDescription(freshData.offer));
        remoteDescriptionSet = true;
        
        // Process queued candidates
        for (const data of candidateQueue) {
            try {
                await peerConnection.addIceCandidate(new RTCIceCandidate(data));
            } catch (e) {
                console.error('Error adding queued ICE candidate:', e);
            }
        }
        candidateQueue = [];

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        await set(ref(db, `rooms/${currentSessionCode}/answer`), {
            type: answer.type,
            sdp: answer.sdp
        });
    }

    // --- Silent video retry loop ---
    // Keep trying to play video silently until it works
    let retryCount = 0;
    const silentRetry = () => {
        if (remoteVideo.videoWidth > 0 && remoteVideo.videoHeight > 0) {
            videoOverlay.classList.add('hidden');
            updateStatus('Connected', 'connected');
            return; // Video is working, stop retrying
        }
        retryCount++;
        if (remoteVideo.srcObject) {
            const tracks = remoteVideo.srcObject.getVideoTracks();
            if (tracks.length > 0 && tracks[0].readyState === 'live') {
                remoteVideo.play().catch(() => {});
            }
        }
        // Keep retrying every 2 seconds for up to 30 seconds
        if (retryCount < 15) {
            connectionTimeout = setTimeout(silentRetry, 2000);
        } else {
            // After 30s of silent retries, try full reconnection silently
            handleConnectionFailure();
        }
    };
    connectionTimeout = setTimeout(silentRetry, 3000);

    // Listen for host disconnect
    onValue(ref(db, `rooms/${currentSessionCode}/disconnected`), snapshot => {
        if (snapshot.val() === true) {
            updateStatus('Host disconnected', 'error');
            showDisconnectModal();
        }
    });
}

// --- Silent video health check ---
function startVideoHealthCheck() {
    if (videoCheckInterval) clearInterval(videoCheckInterval);

    let lastTime = -1;
    let frozenCount = 0;
    videoCheckInterval = setInterval(() => {
        if (!remoteVideo || !remoteVideo.srcObject) return;

        const tracks = remoteVideo.srcObject.getVideoTracks();
        if (tracks.length === 0 || tracks[0].readyState !== 'live') {
            console.warn("Health check: Video track dead");
            // Silently attempt reconnection
            updateStatus('Connecting...', 'connecting');
            return;
        }

        // Check if video is actually progressing (not frozen)
        if (remoteVideo.currentTime === lastTime && !remoteVideo.paused) {
            frozenCount++;
            console.warn("Health check: Video frozen, attempt", frozenCount);
            remoteVideo.play().catch(() => {});
            // If frozen for too long, silently reconnect
            if (frozenCount > 6) {
                frozenCount = 0;
                handleConnectionFailure();
            }
        } else {
            frozenCount = 0;
            // Video is playing fine — make sure overlay is hidden
            if (remoteVideo.videoWidth > 0) {
                videoOverlay.classList.add('hidden');
                updateStatus('Connected', 'connected');
            }
        }
        lastTime = remoteVideo.currentTime;
    }, 5000);
}

// --- Silent reconnection logic ---
async function handleConnectionFailure() {
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        // Even after max attempts, just keep showing 'Connecting...'
        // and let the user manually leave if they want
        videoOverlay.classList.remove('hidden');
        videoOverlay.textContent = 'Connecting...';
        updateStatus('Connecting...', 'connecting');
        // Reset and keep trying forever in the background
        reconnectAttempts = 0;
    }

    reconnectAttempts++;
    videoOverlay.classList.remove('hidden');
    videoOverlay.textContent = 'Connecting...';
    updateStatus('Connecting...', 'connecting');

    // Wait before retry
    await new Promise(r => setTimeout(r, 2000 * reconnectAttempts));

    // Re-fetch room data and try again
    try {
        const roomSnapshot = await new Promise((resolve, reject) => {
            onValue(ref(db, `rooms/${currentSessionCode}`), resolve, { onlyOnce: true });
            setTimeout(() => reject(new Error("Timeout")), 5000);
        });

        const roomData = roomSnapshot.val();
        if (!roomData || !roomData.offer) {
            // Room may not have a fresh offer yet — wait and retry silently
            console.warn("No offer found, will retry...");
            await new Promise(r => setTimeout(r, 3000));
            handleConnectionFailure();
            return;
        }

        await startWebRTCConnection(roomData);
    } catch (err) {
        console.error("Reconnect failed:", err);
        handleConnectionFailure();
    }
}

function showDisconnectModal() {
    cleanupConnection();
    videoOverlay.classList.remove('hidden');
    videoOverlay.innerHTML = `
        <div style="text-align:center;">
            <div style="font-size:2rem;margin-bottom:10px;">👋</div>
            <div>The host ended the session.</div>
            <button onclick="location.reload()" style="margin-top:15px;padding:8px 20px;background:#6366f1;color:white;border:none;border-radius:8px;cursor:pointer;font-size:0.9rem;">
                Join New Session
            </button>
        </div>
    `;
}

// -----------------------------------------------------
// Data Channel (Mouse Interactions)
// -----------------------------------------------------

// Helper to calculate the actual displayed video area (ignoring black bars from object-fit: contain)
function getVideoDisplayRect(video) {
    const rect = video.getBoundingClientRect();
    const vw = video.videoWidth;
    const vh = video.videoHeight;

    if (!vw || !vh) {
        console.warn("Video dimensions not yet loaded");
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }

    const videoRatio = vw / vh;
    const elementRatio = rect.width / rect.height;

    let displayWidth, displayHeight, offsetX, offsetY;

    if (elementRatio > videoRatio) {
        // Pillarboxing (black bars left/right) — video height fills container
        displayHeight = rect.height;
        displayWidth = rect.height * videoRatio;
        offsetX = (rect.width - displayWidth) / 2;
        offsetY = 0;
    } else {
        // Letterboxing (black bars top/bottom) — video width fills container
        displayWidth = rect.width;
        displayHeight = rect.width / videoRatio;
        offsetX = 0;
        offsetY = (rect.height - displayHeight) / 2;
    }

    return {
        left: rect.left + offsetX,
        top: rect.top + offsetY,
        width: displayWidth,
        height: displayHeight
    };
}

// Extract coordinates from mouse event relative to the actual video content
function getVideoCoords(e) {
    const displayRect = getVideoDisplayRect(remoteVideo);
    let xPct = (e.clientX - displayRect.left) / displayRect.width;
    let yPct = (e.clientY - displayRect.top) / displayRect.height;
    xPct = Math.max(0, Math.min(1, xPct));
    yPct = Math.max(0, Math.min(1, yPct));
    return { xPct, yPct };
}

let lastMoveTime = 0;
remoteVideo.addEventListener('mousemove', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    const now = Date.now();
    if (now - lastMoveTime < 30) return; // limit to ~30 FPS
    lastMoveTime = now;
    
    const { xPct, yPct } = getVideoCoords(e);
    dataChannel.send(JSON.stringify({ type: 'pointerMove', xPct, yPct }));
});

remoteVideo.addEventListener('mousedown', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    const { xPct, yPct } = getVideoCoords(e);
    dataChannel.send(JSON.stringify({ type: 'pointerDown', xPct, yPct }));
});

remoteVideo.addEventListener('mouseup', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    const { xPct, yPct } = getVideoCoords(e);
    dataChannel.send(JSON.stringify({ type: 'pointerUp', xPct, yPct }));
});

// Scroll events
remoteVideo.addEventListener('wheel', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    e.preventDefault();
    const { xPct, yPct } = getVideoCoords(e);
    dataChannel.send(JSON.stringify({ 
        type: 'scroll', 
        xPct, yPct, 
        deltaX: e.deltaX, 
        deltaY: e.deltaY 
    }));
}, { passive: false });

// Keyboard Events
window.addEventListener('keydown', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    if (e.target === document.body || e.target === remoteVideo) {
        if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
            e.preventDefault();
        }
    }
    dataChannel.send(JSON.stringify({ type: 'keyDown', key: e.key, code: e.code }));
});

window.addEventListener('keyup', (e) => {
    if (!dataChannel || dataChannel.readyState !== 'open') return;
    dataChannel.send(JSON.stringify({ type: 'keyUp', key: e.key, code: e.code }));
});

// UI Basics
btnCopy.addEventListener('click', () => {
    navigator.clipboard.writeText(currentSessionCode);
    btnCopy.textContent = '✓ Copied';
    setTimeout(() => { btnCopy.textContent = '📋 Copy Code'; }, 2000);
});

btnLeave.addEventListener('click', () => {
    cleanupConnection();
    window.location.reload();
});

// --- AUTO-JOIN FROM URL ---
// If URL has ?code=123456, auto-fill and join
const urlParams = new URLSearchParams(window.location.search);
const codeFromUrl = urlParams.get('code');
if (codeFromUrl && codeFromUrl.length === 6) {
    inputJoinCode.value = codeFromUrl;
    // Small delay to let DOM settle
    setTimeout(() => btnJoin.click(), 500);
}
