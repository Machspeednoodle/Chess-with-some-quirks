const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Chaos Chess WebSocket Server running.");
});

const wss = new WebSocketServer({ server });
const rooms = new Map(); // roomCode -> { white: ws|null, black: ws|null, spectators: Set }

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(roomCode, payload, excludeWs = null) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const peers = [room.white, room.black, ...room.spectators].filter(Boolean);
  for (const peer of peers) {
    if (peer !== excludeWs && peer.readyState === peer.OPEN) {
      peer.send(JSON.stringify(payload));
    }
  }
}

function cleanupClient(ws) {
  const code = ws.roomCode;
  if (!code || !rooms.has(code)) return;
  const room = rooms.get(code);

  let leftSeat = null;
  if (room.white === ws) {
    room.white = null;
    leftSeat = "white";
  } else if (room.black === ws) {
    room.black = null;
    leftSeat = "black";
  } else {
    room.spectators.delete(ws);
  }

  ws.roomCode = null;
  ws.seat = null;

  if (leftSeat) {
    broadcastToRoom(code, { type: "PEER_LEFT", seat: leftSeat });
  }

  if (!room.white && !room.black && room.spectators.size === 0) {
    rooms.delete(code);
  }
}

wss.on("connection", (ws) => {
  ws.roomCode = null;
  ws.seat = null;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "CREATE_ROOM") {
      cleanupClient(ws);
      let code = makeRoomCode();
      while (rooms.has(code)) code = makeRoomCode();

      rooms.set(code, { white: ws, black: null, spectators: new Set() });
      ws.roomCode = code;
      ws.seat = "white";

      sendJson(ws, { type: "ROOM_JOINED", roomCode: code, seat: "white", opponentReady: false });
      return;
    }

    if (msg.type === "JOIN_ROOM") {
      const code = String(msg.roomCode || "").trim().toUpperCase();
      if (!code) {
        sendJson(ws, { type: "ROOM_ERROR", message: "Enter a 4-letter room code." });
        return;
      }

      cleanupClient(ws);
      if (!rooms.has(code)) {
        rooms.set(code, { white: null, black: null, spectators: new Set() });
      }
      const room = rooms.get(code);

      let assignedSeat = "spectator";
      if (!room.white) {
        room.white = ws;
        assignedSeat = "white";
      } else if (!room.black) {
        room.black = ws;
        assignedSeat = "black";
      } else {
        room.spectators.add(ws);
      }

      ws.roomCode = code;
      ws.seat = assignedSeat;

      const opponentReady = Boolean(room.white && room.black);
      sendJson(ws, {
        type: "ROOM_JOINED",
        roomCode: code,
        seat: assignedSeat,
        opponentReady
      });

      broadcastToRoom(
        code,
        { type: "PEER_JOINED", seat: assignedSeat, opponentReady },
        ws
      );
      return;
    }

    if (msg.type === "LEAVE_ROOM") {
      cleanupClient(ws);
      sendJson(ws, { type: "ROOM_LEFT" });
      return;
    }

    // Relay gameplay sync messages to everyone else in the room
    if (
      ws.roomCode &&
      [
        "PHYSICS_LAUNCH",
        "PHYSICS_SNAPSHOT",
        "PHYSICS_SETTLED",
        "BOARD_MOVE",
        "RESET_BOARD",
        "MODE_CHANGE"
      ].includes(msg.type)
    ) {
      broadcastToRoom(ws.roomCode, { ...msg, senderSeat: ws.seat }, ws);
    }
  });

  ws.on("close", () => cleanupClient(ws));
});

server.listen(PORT, () => {
  console.log(`Chaos Chess server listening on ws://localhost:${PORT}`);
});