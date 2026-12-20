const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const cors = require("cors");
const { Server } = require("socket.io");

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_, res) => res.status(200).send("OK"));
app.get("/status", (_, res) => res.status(200).send("Tombola server attivo. Usa /health per il controllo."));

const ttHeaders = {
  "Content-Type": "application/json",
  "Origin": "https://tiktokstalker.com",
  "Referer": "https://tiktokstalker.com/",
  "User-Agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7"
};

app.get("/api/tiktok/stream/:username", async (req, res) => {
  const clean = String(req.params.username || "").trim().replace(/^@+/, "");
  if (!clean) return res.json({ stream_url: "", room_id: "" });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch("https://tiktokstalker.com/api/tiktok/get-live", {
      method: "POST",
      headers: ttHeaders,
      body: JSON.stringify({ username: clean }),
      signal: ctrl.signal
    });
    if (!r.ok) return res.json({ stream_url: "", room_id: "" });
    const json = await r.json();
    const data = json?.data || {};
    if (!data.roomId) return res.json({ stream_url: "", room_id: "" });
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const h264 = streams.find(s => s && s.codec === "h264" && s.flv);
    const anyFlv = streams.find(s => s && s.flv);
    const stream_url = (h264 || anyFlv)?.flv || "";
    return res.json({ stream_url, room_id: String(data.roomId) });
  } catch {
    return res.json({ stream_url: "", room_id: "" });
  } finally {
    clearTimeout(timer);
  }
});

app.get("/api/tiktok/feed", async (req, res) => {
  const room_id = String(req.query.room_id || "");
  const cursor = String(req.query.cursor || "0");
  const gift_cursor = String(req.query.gift_cursor || "0");
  if (!room_id) return res.json({ messages: [], gifts: [], likes: [], stats: {}, cursor, giftCursor: gift_cursor });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch("https://tiktokstalker.com/api/tiktok/get-live-chat", {
      method: "POST",
      headers: ttHeaders,
      body: JSON.stringify({ room_id, cursor, gift_cursor }),
      signal: ctrl.signal
    });
    if (!r.ok) return res.json({ messages: [], gifts: [], likes: [], stats: {}, cursor, giftCursor: gift_cursor });
    const json = await r.json();
    return res.json(json?.data || { messages: [], gifts: [], likes: [], stats: {}, cursor, giftCursor: gift_cursor });
  } catch {
    return res.json({ messages: [], gifts: [], likes: [], stats: {}, cursor, giftCursor: gift_cursor });
  } finally {
    clearTimeout(timer);
  }
});


const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

const DATA_DIR = path.join(__dirname, "data");
const GLOBAL_CHAT_FILE = path.join(DATA_DIR, "global-chat.json");

function loadGlobalChat() {
  try {
    if (!fs.existsSync(GLOBAL_CHAT_FILE)) return [];
    const raw = fs.readFileSync(GLOBAL_CHAT_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-80) : [];
  } catch {
    return [];
  }
}

function saveGlobalChat(messages) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(GLOBAL_CHAT_FILE, JSON.stringify(messages.slice(-80), null, 2), "utf8");
  } catch (err) {
    console.error("Errore salvataggio chat globale:", err.message);
  }
}

const rooms = new Map();
const globalChat = loadGlobalChat();
const globalUsers = new Map();

function createDeck() {
  const nums = Array.from({ length: 90 }, (_, i) => i + 1);
  for (let i = nums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }
  return nums;
}

function generateCard() {
  const colRanges = [
    [1, 9], [10, 19], [20, 29], [30, 39], [40, 49],
    [50, 59], [60, 69], [70, 79], [80, 90]
  ];
  const grid = Array.from({ length: 3 }, () => Array(9).fill(null));

  const rowCols = [0, 1, 2].map(() => {
    const cols = [0, 1, 2, 3, 4, 5, 6, 7, 8].sort(() => Math.random() - 0.5);
    return cols.slice(0, 5).sort((a, b) => a - b);
  });

  for (let c = 0; c < 9; c++) {
    const rowsWithCol = [0, 1, 2].filter(r => rowCols[r].includes(c));
    if (!rowsWithCol.length) continue;
    const [min, max] = colRanges[c];
    const pool = [];
    for (let n = min; n <= max; n++) pool.push(n);
    pool.sort(() => Math.random() - 0.5);
    const picks = pool.slice(0, rowsWithCol.length).sort((a, b) => a - b);
    rowsWithCol.forEach((r, idx) => {
      grid[r][c] = picks[idx];
    });
  }

  return { id: Math.random().toString(36).slice(2, 8), grid };
}

function normalizeRoomCode(code) {
  return String(code || "NATALE26")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 16) || "NATALE26";
}

function getOrCreateRoom(code, creatorId = null, creatorName = null) {
  const key = normalizeRoomCode(code);
  if (!rooms.has(key)) {
    rooms.set(key, {
      code: key,
      creatorId,
      creatorName: creatorName ? String(creatorName).slice(0, 20) : "Giocatore",
      hostId: null,
      deck: createDeck(),
      drawn: [],
      players: new Map(),
      prizes: { ambo: null, terno: null, quaterna: null, cinquina: null, tombola: null },
      liveUsername: "",
      chat: []
    });
  }
  return rooms.get(key);
}

function getActiveRoomsSummary() {
  const list = [];
  for (const [code, room] of rooms.entries()) {
    const onlinePlayers = Array.from(room.players.values()).filter(p => Boolean(p.socketId));
    list.push({
      code,
      creatorId: room.creatorId,
      creatorName: room.creatorName || "Giocatore",
      playersCount: onlinePlayers.length,
      drawnCount: room.drawn.length
    });
  }
  return list.sort((a, b) => b.playersCount - a.playersCount || a.code.localeCompare(b.code));
}

function broadcastLobby() {
  io.emit("lobby_update", {
    rooms: getActiveRoomsSummary(),
    globalOnline: globalUsers.size
  });
}

function serializeRoom(room) {
  return {
    code: room.code,
    creatorId: room.creatorId,
    creatorName: room.creatorName || "Giocatore",
    hostId: room.hostId,
    drawn: room.drawn,
    remaining: room.deck.length,
    prizes: room.prizes,
    chat: room.chat,
    players: Array.from(room.players.values()).map(p => ({
      playerId: p.playerId,
      name: p.name,
      cardsCount: p.cards.length,
      online: Boolean(p.socketId)
    }))
  };
}

function checkPrize(card, drawnSet, prizeType) {
  const rows = card.grid.map(row => row.filter(Boolean));
  const matchedPerRow = rows.map(r => r.filter(n => drawnSet.has(n)).length);
  const totalMatched = matchedPerRow.reduce((a, b) => a + b, 0);

  if (prizeType === "ambo") return matchedPerRow.some(c => c >= 2);
  if (prizeType === "terno") return matchedPerRow.some(c => c >= 3);
  if (prizeType === "quaterna") return matchedPerRow.some(c => c >= 4);
  if (prizeType === "cinquina") return matchedPerRow.some(c => c >= 5);
  if (prizeType === "tombola") return totalMatched >= 15;
  return false;
}

io.on("connection", (socket) => {
  globalUsers.set(socket.id, "Ospite");
  socket.emit("global_chat_history", globalChat);
  broadcastLobby();

  socket.on("set_global_name", (rawName) => {
    const clean = String(rawName || "Ospite").trim().slice(0, 20) || "Ospite";
    globalUsers.set(socket.id, clean);
  });

  socket.on("global_chat_send", ({ name, text }) => {
    const cleanName = String(name || globalUsers.get(socket.id) || "Ospite").trim().slice(0, 20) || "Ospite";
    const cleanText = String(text || "").trim().slice(0, 240);
    if (!cleanText) return;
    globalUsers.set(socket.id, cleanName);

    const msg = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: cleanName,
      text: cleanText,
      time: new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })
    };
    globalChat.push(msg);
    if (globalChat.length > 80) globalChat.shift();
    saveGlobalChat(globalChat);
    io.emit("global_chat_message", msg);
  });

  socket.on("set_room_live_user", ({ username }) => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room) return;
    const isCreator = room.creatorId ? room.creatorId === playerId : room.hostId === playerId;
    if (!isCreator) return;
    const clean = String(username || "").trim().replace(/^@+/, "").slice(0, 32);
    room.liveUsername = clean;
    io.to(room.code).emit("room_state", serializeRoom(room));
  });

  socket.on("room_chat_send", ({ text }) => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room) return;
    const player = room.players.get(playerId);
    const cleanName = String(player?.name || globalUsers.get(socket.id) || "Giocatore").slice(0, 20);
    const cleanText = String(text || "").trim().slice(0, 240);
    if (!cleanText) return;

    const msg = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: cleanName,
      text: cleanText,
      time: new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })
    };
    room.chat.push(msg);
    if (room.chat.length > 80) room.chat.shift();
    io.to(room.code).emit("room_chat_message", msg);
  });

  socket.on("join_room", ({ code, playerId, name, cardsCount = 2 }) => {
    const cleanName = String(name || globalUsers.get(socket.id) || "Giocatore").trim().slice(0, 20) || "Giocatore";
    globalUsers.set(socket.id, cleanName);

    const room = getOrCreateRoom(code, playerId, cleanName);
    if (!room.creatorId) {
      room.creatorId = playerId;
      room.creatorName = cleanName;
    }
    if (!room.hostId) room.hostId = playerId;

    const safeCount = Math.max(1, Math.min(6, Number(cardsCount) || 2));
    const existed = room.players.has(playerId);
    let player = room.players.get(playerId);

    if (!player) {
      const cards = Array.from({ length: safeCount }, generateCard);
      player = { playerId, name: cleanName, cards, socketId: socket.id };
      room.players.set(playerId, player);
    } else {
      player.socketId = socket.id;
      player.name = cleanName;
      if (room.creatorId === playerId) room.creatorName = cleanName;
    }

    socket.join(room.code);
    socket.data = { code: room.code, playerId };

    socket.emit("init_player", {
      playerId,
      isHost: room.hostId === playerId,
      isCreator: room.creatorId === playerId,
      cards: player.cards,
      room: serializeRoom(room)
    });

    io.to(room.code).emit("player_joined", {
      code: room.code,
      name: player.name,
      cardsCount: player.cards.length,
      isNew: !existed
    });

    io.to(room.code).emit("room_state", serializeRoom(room));
    broadcastLobby();
  });

  socket.on("leave_room", () => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room) return;
    const player = room.players.get(playerId);
    if (player) {
      player.socketId = null;
      if (room.hostId === playerId) {
        const nextOnline = Array.from(room.players.values()).find(p => p.socketId);
        room.hostId = nextOnline ? nextOnline.playerId : null;
      }
    }
    if (player) {
      io.to(room.code).emit("player_left", { code: room.code, name: player.name });
    }
    socket.leave(room.code);
    socket.data = {};
    io.to(room.code).emit("room_state", serializeRoom(room));
    broadcastLobby();
  });

  socket.on("draw_number", () => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room || (room.creatorId ? room.creatorId !== playerId : room.hostId !== playerId)) return;
    if (!room.deck.length) return;

    const number = room.deck.pop();
    room.drawn.push(number);
    io.to(room.code).emit("number_drawn", { number, room: serializeRoom(room) });
    broadcastLobby();
  });

  socket.on("claim_prize", ({ prizeType }) => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room || !Object.prototype.hasOwnProperty.call(room.prizes, prizeType)) return;
    if (room.prizes[prizeType]) {
      socket.emit("claim_result", { ok: false, reason: "Premio già assegnato." });
      return;
    }

    const player = room.players.get(playerId);
    if (!player) return;

    const drawnSet = new Set(room.drawn);
    const valid = player.cards.some(card => checkPrize(card, drawnSet, prizeType));

    if (!valid) {
      socket.emit("claim_result", { ok: false, reason: "Controllo fallito: non hai ancora quel premio." });
      return;
    }

    room.prizes[prizeType] = { playerId, name: player.name, at: room.drawn.length };
    io.to(room.code).emit("prize_won", { prizeType, winner: player.name, room: serializeRoom(room) });
  });

  socket.on("reset_game", () => {
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (!room || room.hostId !== playerId) return;

    room.deck = createDeck();
    room.drawn = [];
    room.prizes = { ambo: null, terno: null, quaterna: null, cinquina: null, tombola: null };
    for (const p of room.players.values()) {
      p.cards = Array.from({ length: p.cards.length || 2 }, generateCard);
      if (p.socketId) io.to(p.socketId).emit("cards_updated", p.cards);
    }
    io.to(room.code).emit("room_state", serializeRoom(room));
    broadcastLobby();
  });

  socket.on("disconnect", () => {
    globalUsers.delete(socket.id);
    const { code, playerId } = socket.data || {};
    const room = rooms.get(code);
    if (room) {
      const player = room.players.get(playerId);
      if (player && player.socketId === socket.id) {
        player.socketId = null;
        if (room.hostId === playerId) {
          const nextOnline = Array.from(room.players.values()).find(p => p.socketId);
          room.hostId = nextOnline ? nextOnline.playerId : null;
        }
        io.to(room.code).emit("player_left", { code: room.code, name: player.name });
        io.to(room.code).emit("room_state", serializeRoom(room));
      }
    }
    broadcastLobby();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Tombola server listening on ${PORT}`));
