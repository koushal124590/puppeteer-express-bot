const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

// Helper to generate a 6-digit code
function generateCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('create-room', (callback) => {
    const code = generateCode();
    socket.join(code);
    console.log(`Socket ${socket.id} created room ${code}`);
    callback({ success: true, code });
  });

  socket.on('join-room', (code, callback) => {
    const room = io.sockets.adapter.rooms.get(code);
    if (room && room.size > 0) {
      if (room.size >= 2) {
        callback({ success: false, error: 'Room is full (max 2 participants).' });
        return;
      }
      socket.join(code);
      console.log(`Socket ${socket.id} joined room ${code}`);
      
      // Notify the host that a guest joined, so the host can send the WebRTC Offer
      socket.to(code).emit('guest-joined', socket.id);
      
      callback({ success: true });
    } else {
      callback({ success: false, error: 'Room not found or expired.' });
    }
  });

  // Relay WebRTC signaling data
  socket.on('signal', (data) => {
    // data: { code, type: 'offer'|'answer'|'ice-candidate', payload: ... }
    socket.to(data.code).emit('signal', {
      sender: socket.id,
      type: data.type,
      payload: data.payload
    });
  });

  socket.on('disconnecting', () => {
    for (const room of socket.rooms) {
      if (room !== socket.id) {
        socket.to(room).emit('peer-disconnected');
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Signaling Server listening on port ${PORT}`);
});
