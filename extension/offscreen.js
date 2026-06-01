const firebaseConfig = {
  apiKey: "AIzaSyCqeh0KJOuVfc4rmGwXqkTH94OJn664xNo",
  authDomain: "remote-13595.firebaseapp.com",
  databaseURL: "https://remote-13595-default-rtdb.firebaseio.com",
  projectId: "remote-13595",
  storageBucket: "remote-13595.firebasestorage.app",
  messagingSenderId: "1062950379455",
  appId: "1:1062950379455:web:86e473c5f97c251a0acb0a"
};

// Force Firebase to retry WebSockets instead of falling back to long-polling (which violates MV3 CSP)
for (let i = 0; i < localStorage.length; i++) {
  const key = localStorage.key(i);
  if (key && key.startsWith('firebase:previous_websocket_failure')) {
    localStorage.removeItem(key);
  }
}

firebase.initializeApp(firebaseConfig);
const db = firebase.database();

let localStream;
let peerConnection;
let dataChannel;
let currentSessionCode;
let roomRef;
let isCreatingPeerConnection = false; // Prevent overlapping createPeerConnection calls

const configuration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
        { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
        { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" }
    ]
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== 'offscreen') return false;

    if (message.type === 'ping') {
        sendResponse('pong');
        return false;
    }

    if (message.type === 'start-streaming') {
        handleStartStreaming(message.streamId, message.customCode);
        return false;
    }
});

async function handleStartStreaming(streamId, customCode) {
    try {
        // Clean up any previous session
        if (localStream) {
            try { localStream.getTracks().forEach(track => track.stop()); } catch(e) {}
        }
        if (peerConnection) {
            try { peerConnection.close(); } catch(e) {}
            peerConnection = null;
        }

        // Small delay to ensure offscreen document is fully settled
        await new Promise(r => setTimeout(r, 300));

        localStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                mandatory: {
                    chromeMediaSource: 'tab',
                    chromeMediaSourceId: streamId
                }
            }
        });

        console.log("Got local stream:", localStream.id);

        // Use custom code or generate a random 6-digit code
        currentSessionCode = customCode || Math.floor(100000 + Math.random() * 900000).toString();
        roomRef = db.ref(`rooms/${currentSessionCode}`);
        
        // Clear old data and set creation time with timeout
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("Firebase write timeout")), 10000));
        await Promise.race([
            roomRef.set({ createdAt: Date.now() }),
            timeoutPromise
        ]);

        // --- Reusable function to create a fresh PeerConnection and offer ---
        async function createPeerConnection() {
            // Prevent overlapping calls
            if (isCreatingPeerConnection) {
                console.log("createPeerConnection already in progress, skipping...");
                return;
            }
            isCreatingPeerConnection = true;

            try {
                // Detach old listeners to prevent leaks
                try { roomRef.child('answer').off(); } catch(e) {}
                try { roomRef.child('calleeCandidates').off(); } catch(e) {}

                // Close existing connection if any
                if (peerConnection) {
                    try { peerConnection.close(); } catch(e) {}
                    peerConnection = null;
                }

                // Make sure local stream is still alive
                if (!localStream || localStream.getVideoTracks().length === 0 || localStream.getVideoTracks()[0].readyState !== 'live') {
                    console.error("Local stream is dead, cannot create peer connection");
                    isCreatingPeerConnection = false;
                    return;
                }

                let remoteDescriptionSet = false;
                let candidateQueue = [];

                peerConnection = new RTCPeerConnection(configuration);
                dataChannel = peerConnection.createDataChannel('control');
                setupDataChannel(dataChannel);

                localStream.getTracks().forEach(track => {
                    try {
                        peerConnection.addTrack(track, localStream);
                    } catch(e) {
                        console.error("Failed to add track:", e);
                    }
                });

                peerConnection.onicecandidate = event => {
                    if (event.candidate) {
                        try {
                            roomRef.child('callerCandidates').push(event.candidate.toJSON());
                        } catch(e) {
                            console.error("Failed to push ICE candidate:", e);
                        }
                    }
                };

                // Monitor connection state for guest disconnect
                let disconnectTimer = null;
                let hasTriggeredReset = false; // Prevent double reset

                peerConnection.oniceconnectionstatechange = () => {
                    if (!peerConnection) return;
                    const state = peerConnection.iceConnectionState;
                    console.log("Host ICE state:", state);

                    // Clear any pending disconnect timer
                    if (disconnectTimer) {
                        clearTimeout(disconnectTimer);
                        disconnectTimer = null;
                    }

                    if (state === 'connected' || state === 'completed') {
                        console.log("Guest connected successfully");
                        hasTriggeredReset = false;
                    } else if (state === 'disconnected') {
                        // 'disconnected' is often TEMPORARY (tab switch, network blip)
                        // Wait 15 seconds before assuming guest is truly gone
                        console.log("Guest may have disconnected, waiting 15s...");
                        disconnectTimer = setTimeout(() => {
                            if (peerConnection && peerConnection.iceConnectionState === 'disconnected' && !hasTriggeredReset) {
                                hasTriggeredReset = true;
                                console.log("Guest confirmed gone. Preparing for new guest...");
                                safeResetForNewGuest();
                            }
                        }, 15000);
                    } else if (state === 'failed') {
                        if (!hasTriggeredReset) {
                            hasTriggeredReset = true;
                            console.log("Connection failed. Preparing for new guest...");
                            safeResetForNewGuest();
                        }
                    }
                    // 'closed' — do nothing, session is being stopped intentionally
                };

                // Also monitor general connection state
                peerConnection.onconnectionstatechange = () => {
                    if (!peerConnection) return;
                    const state = peerConnection.connectionState;
                    console.log("Host connection state:", state);
                };

                // Clear old signaling data before creating new offer
                try { await roomRef.child('callerCandidates').remove(); } catch(e) {}

                const offer = await peerConnection.createOffer();
                await peerConnection.setLocalDescription(offer);
                await roomRef.child('offer').set({
                    type: offer.type,
                    sdp: offer.sdp
                });

                console.log("New offer created, waiting for guest...");

                // Listen for answer from guest
                roomRef.child('answer').on('value', async snapshot => {
                    try {
                        const answer = snapshot.val();
                        if (answer && peerConnection && peerConnection.signalingState !== 'closed' && !peerConnection.currentRemoteDescription) {
                            console.log("Guest answer received, connecting...");
                            const rtcSessionDescription = new RTCSessionDescription(answer);
                            await peerConnection.setRemoteDescription(rtcSessionDescription);
                            remoteDescriptionSet = true;
                            
                            // Process queued candidates
                            for (const data of candidateQueue) {
                                try {
                                    await peerConnection.addIceCandidate(new RTCIceCandidate(data));
                                } catch (e) {
                                    console.error('Error adding queued ICE candidate', e);
                                }
                            }
                            candidateQueue = [];
                        }
                    } catch(e) {
                        console.error("Error processing answer:", e);
                    }
                });

                // Listen for remote ICE candidates from guest
                roomRef.child('calleeCandidates').on('child_added', async snapshot => {
                    try {
                        const data = snapshot.val();
                        if (data) {
                            if (remoteDescriptionSet && peerConnection && peerConnection.signalingState !== 'closed') {
                                await peerConnection.addIceCandidate(new RTCIceCandidate(data));
                            } else {
                                candidateQueue.push(data);
                            }
                        }
                    } catch(e) {
                        console.error('Error adding ICE candidate:', e);
                    }
                });
            } catch(e) {
                console.error("createPeerConnection error:", e);
            } finally {
                isCreatingPeerConnection = false;
            }
        }

        // Safe helper to reset for new guest
        function safeResetForNewGuest() {
            try { roomRef.child('answer').off(); } catch(e) {}
            try { roomRef.child('calleeCandidates').off(); } catch(e) {}
            try { roomRef.child('answer').remove(); } catch(e) {}
            try { roomRef.child('calleeCandidates').remove(); } catch(e) {}
            try { roomRef.child('callerCandidates').remove(); } catch(e) {}
            // Create fresh offer for next guest after a delay
            setTimeout(() => createPeerConnection(), 2000);
        }

        // Start the first peer connection
        await createPeerConnection();

        // Monitor the video track — if it ends, DON'T stop the session
        // Just log it. The stream can survive track pause/mute events.
        const videoTrack = localStream.getVideoTracks()[0];
        if (videoTrack) {
            videoTrack.onended = () => {
                console.warn("Video track ended — this may be temporary");
                // Only report fatal error if the track is truly dead and won't come back
                // Check after a delay
                setTimeout(() => {
                    if (localStream && localStream.getVideoTracks().length > 0) {
                        const currentTrack = localStream.getVideoTracks()[0];
                        if (currentTrack.readyState === 'ended') {
                            console.error("Track confirmed dead after delay");
                            chrome.runtime.sendMessage({ type: 'OFFSCREEN_ERROR', error: "Stream ended. Please restart the session." });
                        } else {
                            console.log("Track recovered, no action needed");
                        }
                    }
                }, 3000);
            };

            videoTrack.onmute = () => {
                console.log("Video track muted — this is normal during tab switches");
            };

            videoTrack.onunmute = () => {
                console.log("Video track unmuted — stream is back");
            };
        }

        // Disconnect hook — only close if explicitly disconnected by host
        roomRef.child('disconnected').on('value', snapshot => {
            if (snapshot.val() === true) {
                console.log("Host explicitly disconnected");
                if (peerConnection) {
                    try { peerConnection.close(); } catch(e) {}
                }
            }
        });

        // Cleanup on disconnect
        roomRef.onDisconnect().remove();

        // ONLY NOW tell background script we are ready and give the code
        chrome.runtime.sendMessage({ type: 'CODE_GENERATED', code: currentSessionCode });

    } catch (err) {
        console.error('Error getting tab media:', err);
        chrome.runtime.sendMessage({ type: 'OFFSCREEN_ERROR', error: err.message || String(err) });
    }
}

function setupDataChannel(channel) {
    channel.onmessage = event => {
        try {
            const data = JSON.parse(event.data);
            chrome.runtime.sendMessage({
                type: 'GUEST_INPUT',
                payload: data
            });
        } catch(e) {
            console.error("Failed to parse data channel message:", e);
        }
    };
    channel.onerror = (event) => {
        // RTCErrorEvent — extract useful info, ignore non-fatal
        const err = event.error;
        if (err) {
            console.warn("Data channel error:", err.errorDetail || err.message || "unknown");
        }
        // Data channel errors during reconnection are expected and non-fatal
    };
    channel.onclose = () => {
        console.log("Data channel closed");
    };
}
