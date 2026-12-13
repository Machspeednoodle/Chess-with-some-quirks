const canvas = document.getElementById("board");
const ctx = canvas.getContext("2d");
const turnLabel = document.getElementById("turn-label");
const modeLabel = document.getElementById("mode-label");
const statusLabel = document.getElementById("status-label");
const gameOverBanner = document.getElementById("game-over-banner");
const resetBtn = document.getElementById("reset-btn");

const sidebar = document.getElementById("sidebar");
const openSidebarBtn = document.getElementById("open-sidebar");
const closeSidebarBtn = document.getElementById("close-sidebar");
const modeItems = document.querySelectorAll(".mode-item");

const physicsPanel = document.getElementById("physics-panel");
const forceReadout = document.getElementById("force-readout");
const forceRangeHint = document.getElementById("force-range-hint");
const forceAllowedZone = document.getElementById("force-allowed-zone");
const forceFill = document.getElementById("force-fill");
const forceSlider = document.getElementById("force-slider");
const spinControl = document.getElementById("spin-control");
const spinReadout = document.getElementById("spin-readout");
const spinSlider = document.getElementById("spin-slider");
const pieceStats = document.getElementById("piece-stats");

const debugToggleBtn = document.getElementById("debug-toggle-btn");
const debugPanel = document.getElementById("debug-panel");
const toggleHitboxBtn = document.getElementById("toggle-hitbox-btn");
const stepFrameBtn = document.getElementById("step-frame-btn");
const forceTurnBtn = document.getElementById("force-turn-btn");
const debugMeta = document.getElementById("debug-meta");
const debugLog = document.getElementById("debug-log");

const hostRoomBtn = document.getElementById("host-room-btn");
const roomCodeInput = document.getElementById("room-code-input");
const joinRoomBtn = document.getElementById("join-room-btn");
const leaveRoomBtn = document.getElementById("leave-room-btn");
const seatLabel = document.getElementById("seat-label");
const netStatus = document.getElementById("net-status");

const ROWS = 8;
const COLS = 8;
const TILE_SIZE = canvas.width / COLS;
const PEER_PREFIX = "chaoschess-v1-";

const PIECE_LABELS = {
  king: "K",
  queen: "Q",
  rook: "R",
  bishop: "B",
  knight: "N",
  pawn: "P"
};

const SPRITE_CODE = {
  white: { king: "wk", queen: "wq", rook: "wr", bishop: "wb", knight: "wn", pawn: "wp" },
  black: { king: "bk", queen: "bq", rook: "br", bishop: "bb", knight: "bn", pawn: "bp" }
};

const sprites = {};
let loadedSpriteCount = 0;
const totalSpriteCount = 12;

for (const team of ["white", "black"]) {
  sprites[team] = {};
  for (const type of Object.keys(SPRITE_CODE[team])) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = `https://images.chesscomfiles.com/chess-themes/pieces/neo/150/${SPRITE_CODE[team][type]}.png`;
    img.loadedOk = false;
    img.onload = () => {
      img.loadedOk = true;
      loadedSpriteCount++;
      updateDebugMeta();
      draw();
    };
    img.onerror = () => {
      updateDebugMeta();
    };
    sprites[team][type] = img;
  }
}

const PHYSICS_SPECS = {
  pawn:   { radius: 25, mass: 1.0, breakForce: 3.0, minForce: 1, maxForce: 3, perk: "Light agile puck" },
  knight: { radius: 28, mass: 1.6, breakForce: 6.5, minForce: 4, maxForce: 8, perk: "Spring Ricochet + Shockwave" },
  bishop: { radius: 28, mass: 1.4, breakForce: 6.0, minForce: 7, maxForce: 13, perk: "Up to ~90° Spin Hook" },
  rook:   { radius: 30, mass: 2.6, breakForce: 11.0, minForce: 5, maxForce: 8, perk: "Battering Ram (heavy carry-through)" },
  queen:  { radius: 31, mass: 3.0, breakForce: 14.0, minForce: 1, maxForce: 20, perk: "Omni-Slam multi-pierce" },
  king:   { radius: 30, mass: 2.0, breakForce: 8.0, minForce: 1, maxForce: 1, perk: "Royal target (loss on capture)" }
};

let currentMode = "Physics";
let board = [];
let physicsPieces = [];
let turn = "white";
let selected = null;
let validMoves = [];
let enPassantTarget = null;

let gameOver = false;
let winnerTeam = null;

let selectedPhysicsPiece = null;
let selectedForce = 1;
let bishopSpin = 0;
let aimPos = null;
let isSimulating = false;
let isRemoteAuthoritativeSim = false;
let animFrameId = null;
let lastSnapshotTime = 0;

let showShadedHitboxes = true;
let lastDebugMessage = "Ready.";

// PeerJS multiplayer state
let peer = null;
let dataConn = null;
let roomCode = null;
let mySeat = "local"; // "local" | "white" | "black"

function makeShortCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function canControlTeam(team) {
  if (mySeat === "local") return true;
  return mySeat === team;
}

function sendNet(payload) {
  if (dataConn && dataConn.open) {
    dataConn.send(payload);
  }
}

function updateNetUI(statusText) {
  if (statusText) netStatus.textContent = statusText;
  seatLabel.textContent = roomCode ? `Seat: ${mySeat.toUpperCase()} (${roomCode})` : "Seat: Local";
  const inSession = Boolean(peer || roomCode);
  hostRoomBtn.disabled = inSession;
  joinRoomBtn.disabled = inSession;
  leaveRoomBtn.classList.toggle("hidden", !inSession);
}

function attachDataConnection(conn) {
  dataConn = conn;

  conn.on("open", () => {
    updateNetUI(`Connected (${mySeat === "white" ? "Host" : "Guest"})`);
    logDebug(`Peer connection open as ${mySeat}.`);
    if (mySeat === "white") {
      sendNet({ type: "MODE_CHANGE", mode: currentMode });
    }
    updatePhysicsPanel();
  });

  conn.on("data", (msg) => {
    if (!msg || typeof msg !== "object") return;
    handlePeerMessage(msg);
  });

  conn.on("close", () => {
    updateNetUI("Friend disconnected");
    logDebug("Friend disconnected.");
  });

  conn.on("error", () => {
    updateNetUI("Connection error");
  });
}

function leaveSession() {
  if (dataConn) {
    dataConn.close();
    dataConn = null;
  }
  if (peer) {
    peer.destroy();
    peer = null;
  }
  roomCode = null;
  mySeat = "local";
  updateNetUI("Ready to host or join");
  logDebug("Left room; back to Local play.");
  updatePhysicsPanel();
}

hostRoomBtn.addEventListener("click", () => {
  if (typeof Peer === "undefined") {
    updateNetUI("PeerJS failed to load (check internet)");
    return;
  }
  leaveSession();
  const code = makeShortCode();
  roomCode = code;
  mySeat = "white";
  roomCodeInput.value = code;
  updateNetUI("Hosting room...");
  updatePhysicsPanel();

  peer = new Peer(PEER_PREFIX + code);
  peer.on("open", () => {
    updateNetUI(`Code: ${code} (Waiting for friend...)`);
    logDebug(`Hosting room ${code} as White.`);
  });
  peer.on("connection", (conn) => {
    attachDataConnection(conn);
  });
  peer.on("error", (err) => {
    updateNetUI(err.type === "unavailable-id" ? "Code taken—try Host again" : "Host error");
  });
});

joinRoomBtn.addEventListener("click", () => {
  if (typeof Peer === "undefined") {
    updateNetUI("PeerJS failed to load (check internet)");
    return;
  }
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) {
    updateNetUI("Type your friend's room code first");
    return;
  }
  leaveSession();
  roomCode = code;
  mySeat = "black";
  updateNetUI(`Joining ${code}...`);
  updatePhysicsPanel();

  peer = new Peer();
  peer.on("open", () => {
    const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
    attachDataConnection(conn);
  });
  peer.on("error", () => {
    updateNetUI("Could not find room code");
  });
});

leaveRoomBtn.addEventListener("click", leaveSession);

function logDebug(msg) {
  lastDebugMessage = msg;
  if (debugLog) debugLog.textContent = msg;
  updateDebugMeta();
}

function updateDebugMeta() {
  if (!debugMeta) return;
  const aliveCount = physicsPieces.filter((p) => p.alive).length;
  debugMeta.textContent =
    `Sprites: ${loadedSpriteCount}/${totalSpriteCount} | Alive: ${aliveCount} | ` +
    `Simulating: ${isSimulating} | Seat: ${mySeat}`;
}

function triggerGameOver(loserTeam, reason) {
  if (gameOver) return;
  gameOver = true;
  winnerTeam = loserTeam === "white" ? "black" : "white";
  isSimulating = false;
  isRemoteAuthoritativeSim = false;
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  selectedPhysicsPiece = null;
  selected = null;
  validMoves = [];
  aimPos = null;

  const winnerCap = winnerTeam[0].toUpperCase() + winnerTeam.slice(1);
  const loserCap = loserTeam[0].toUpperCase() + loserTeam.slice(1);
  const msg = `${winnerCap} Wins! ${loserCap}'s King was ${reason}.`;

  gameOverBanner.textContent = msg;
  gameOverBanner.classList.remove("hidden");
  statusLabel.textContent = `Status: ${winnerCap} Wins`;
  logDebug(`GAME OVER: ${msg}`);
  updatePhysicsPanel();
  updateHUD();
  draw();
}

function createPieceEntity(type, team, r, c) {
  const spec = PHYSICS_SPECS[type];
  return {
    id: `${team}-${type}-${r}-${c}`,
    type,
    team,
    hp: 1,
    hasMoved: false,
    attachedSpider: null,
    alive: true,
    x: c * TILE_SIZE + TILE_SIZE / 2,
    y: r * TILE_SIZE + TILE_SIZE / 2,
    vx: 0,
    vy: 0,
    spin: 0,
    rotation: 0,
    angularVel: 0,
    shockwaveUsed: false,
    radius: spec.radius,
    mass: spec.mass,
    breakForce: spec.breakForce
  };
}

function initBoard() {
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }

  board = Array.from({ length: ROWS }, (_, r) =>
    Array.from({ length: COLS }, (_, c) => ({
      row: r,
      col: c,
      walkable: true,
      mine: false,
      crater: false,
      piece: null
    }))
  );

  physicsPieces = [];
  const backRank = ["rook", "knight", "bishop", "queen", "king", "bishop", "knight", "rook"];

  for (let c = 0; c < COLS; c++) {
    const bBack = createPieceEntity(backRank[c], "black", 0, c);
    const bPawn = createPieceEntity("pawn", "black", 1, c);
    const wPawn = createPieceEntity("pawn", "white", 6, c);
    const wBack = createPieceEntity(backRank[c], "white", 7, c);

    board[0][c].piece = bBack;
    board[1][c].piece = bPawn;
    board[6][c].piece = wPawn;
    board[7][c].piece = wBack;

    physicsPieces.push(bBack, bPawn, wPawn, wBack);
  }

  turn = "white";
  selected = null;
  validMoves = [];
  enPassantTarget = null;
  gameOver = false;
  winnerTeam = null;
  gameOverBanner.classList.add("hidden");
  statusLabel.textContent = "Status: Active";

  selectedPhysicsPiece = null;
  aimPos = null;
  isSimulating = false;
  isRemoteAuthoritativeSim = false;
  bishopSpin = 0;
  spinSlider.value = 0;

  syncModeUI();
  updatePhysicsPanel();
  updateHUD();
  logDebug(`Initialized ${currentMode} board.`);
  draw();
}

function syncModeUI() {
  const isPhysics = currentMode === "Physics";
  physicsPanel.classList.toggle("hidden", !isPhysics);
}

function updatePhysicsPanel() {
  if (currentMode !== "Physics") return;

  const myTurn = canControlTeam(turn);

  if (gameOver) {
    physicsPanel.classList.add("dimmed");
    forceSlider.disabled = true;
    forceReadout.textContent = "Match Over";
    forceRangeHint.textContent = "Allowed: —";
    forceAllowedZone.style.bottom = "0%";
    forceAllowedZone.style.height = "0%";
    forceFill.style.height = "0%";
    spinControl.classList.add("hidden");
    pieceStats.textContent = "Click Reset Board to start a new match.";
    return;
  }

  if (!myTurn) {
    physicsPanel.classList.add("dimmed");
    forceSlider.disabled = true;
    forceReadout.textContent = `${turn[0].toUpperCase() + turn.slice(1)}'s Turn`;
    forceRangeHint.textContent = "Waiting for opponent";
    forceAllowedZone.style.bottom = "0%";
    forceAllowedZone.style.height = "0%";
    forceFill.style.height = "0%";
    spinControl.classList.add("hidden");
    pieceStats.textContent = `You control ${mySeat}. Wait for ${turn} to finish.`;
    return;
  }

  if (!selectedPhysicsPiece || !selectedPhysicsPiece.alive || isSimulating) {
    physicsPanel.classList.add("dimmed");
    forceSlider.disabled = true;
    forceReadout.textContent = isSimulating ? "Simulating..." : "No piece selected";
    forceRangeHint.textContent = "Allowed: —";
    forceAllowedZone.style.bottom = "0%";
    forceAllowedZone.style.height = "0%";
    forceFill.style.height = "0%";
    spinControl.classList.add("hidden");
    pieceStats.textContent = "Select a friendly piece to see its force range.";
    return;
  }

  const spec = PHYSICS_SPECS[selectedPhysicsPiece.type];
  physicsPanel.classList.remove("dimmed");
  forceSlider.disabled = false;
  forceSlider.min = spec.minForce;
  forceSlider.max = spec.maxForce;

  if (selectedForce < spec.minForce || selectedForce > spec.maxForce) {
    selectedForce = spec.minForce;
  }
  forceSlider.value = selectedForce;

  const bottomPct = ((spec.minForce - 1) / 19) * 100;
  const heightPct = ((spec.maxForce - spec.minForce + 1) / 20) * 100;
  forceAllowedZone.style.bottom = `${bottomPct}%`;
  forceAllowedZone.style.height = `${heightPct}%`;

  const fillPct = (selectedForce / 20) * 100;
  forceFill.style.height = `${fillPct}%`;

  const totalForce = (selectedForce * selectedPhysicsPiece.mass).toFixed(1);
  forceReadout.textContent = `Speed: ${selectedForce} (F: ${totalForce})`;
  forceRangeHint.textContent = `Allowed: ${spec.minForce}–${spec.maxForce}`;

  if (selectedPhysicsPiece.type === "bishop") {
    spinControl.classList.remove("hidden");
    const estDeg = Math.round(Math.min(95, Math.abs(bishopSpin) * 6.2));
    const spinText =
      bishopSpin === 0
        ? "0 (Straight)"
        : bishopSpin > 0
          ? `+${bishopSpin} (~${estDeg}° Right Hook)`
          : `${bishopSpin} (~${estDeg}° Left Hook)`;
    spinReadout.textContent = spinText;
  } else {
    spinControl.classList.add("hidden");
  }

  pieceStats.textContent =
    `M:${selectedPhysicsPiece.mass} · BF:${selectedPhysicsPiece.breakForce} · ${spec.perk}`;
}

function inBounds(r, c) {
  return r >= 0 && r < ROWS && c >= 0 && c < COLS;
}

function getAttackSquares(r, c) {
  const piece = board[r][c].piece;
  if (!piece) return [];
  const attacks = [];
  const dir = piece.team === "white" ? -1 : 1;

  const addSlide = (dr, dc) => {
    let nr = r + dr;
    let nc = c + dc;
    while (inBounds(nr, nc)) {
      const target = board[nr][nc];
      if (!target.walkable || target.crater) break;
      attacks.push({ row: nr, col: nc });
      if (target.piece) break;
      nr += dr;
      nc += dc;
    }
  };

  if (piece.type === "pawn") {
    for (const dc of [-1, 1]) {
      if (inBounds(r + dir, c + dc)) attacks.push({ row: r + dir, col: c + dc });
    }
  }
  if (piece.type === "rook" || piece.type === "queen") {
    addSlide(-1, 0); addSlide(1, 0); addSlide(0, -1); addSlide(0, 1);
  }
  if (piece.type === "bishop" || piece.type === "queen") {
    addSlide(-1, -1); addSlide(-1, 1); addSlide(1, -1); addSlide(1, 1);
  }
  if (piece.type === "knight") {
    const jumps = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    for (const [dr, dc] of jumps) {
      if (inBounds(r + dr, c + dc)) attacks.push({ row: r + dr, col: c + dc });
    }
  }
  if (piece.type === "king") {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if ((dr !== 0 || dc !== 0) && inBounds(r + dr, c + dc)) {
          attacks.push({ row: r + dr, col: c + dc });
        }
      }
    }
  }
  return attacks;
}

function isSquareAttacked(targetRow, targetCol, byTeam) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p = board[r][c].piece;
      if (p && p.team === byTeam) {
        if (getAttackSquares(r, c).some((sq) => sq.row === targetRow && sq.col === targetCol)) {
          return true;
        }
      }
    }
  }
  return false;
}

function getValidMoves(r, c) {
  const tile = board[r][c];
  const piece = tile.piece;
  if (!piece) return [];

  const moves = [];
  const dir = piece.team === "white" ? -1 : 1;
  const enemyTeam = piece.team === "white" ? "black" : "white";

  const canLand = (tr, tc) => {
    if (!inBounds(tr, tc)) return false;
    const target = board[tr][tc];
    if (!target.walkable || target.crater) return false;
    return !target.piece || target.piece.team !== piece.team;
  };

  const addSlide = (dr, dc) => {
    let nr = r + dr;
    let nc = c + dc;
    while (inBounds(nr, nc)) {
      const target = board[nr][nc];
      if (!target.walkable || target.crater) break;
      if (!target.piece) {
        moves.push({ row: nr, col: nc });
      } else {
        if (target.piece.team !== piece.team) moves.push({ row: nr, col: nc });
        break;
      }
      nr += dr;
      nc += dc;
    }
  };

  if (piece.type === "pawn") {
    const startRow = piece.team === "white" ? 6 : 1;
    if (inBounds(r + dir, c) && !board[r + dir][c].piece && !board[r + dir][c].crater) {
      moves.push({ row: r + dir, col: c });
      if (r === startRow && !board[r + dir * 2][c].piece && !board[r + dir * 2][c].crater) {
        moves.push({ row: r + dir * 2, col: c, isDoublePawn: true });
      }
    }
    for (const dc of [-1, 1]) {
      const nr = r + dir;
      const nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      if (board[nr][nc].piece && board[nr][nc].piece.team !== piece.team) {
        moves.push({ row: nr, col: nc });
      }
      if (enPassantTarget && enPassantTarget.row === nr && enPassantTarget.col === nc) {
        moves.push({ row: nr, col: nc, isEnPassant: true });
      }
    }
  }

  if (piece.type === "rook" || piece.type === "queen") {
    addSlide(-1, 0); addSlide(1, 0); addSlide(0, -1); addSlide(0, 1);
  }
  if (piece.type === "bishop" || piece.type === "queen") {
    addSlide(-1, -1); addSlide(-1, 1); addSlide(1, -1); addSlide(1, 1);
  }
  if (piece.type === "knight") {
    const jumps = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    for (const [dr, dc] of jumps) {
      if (canLand(r + dr, c + dc)) moves.push({ row: r + dr, col: c + dc });
    }
  }
  if (piece.type === "king") {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if ((dr !== 0 || dc !== 0) && canLand(r + dr, c + dc)) {
          moves.push({ row: r + dr, col: c + dc });
        }
      }
    }
    if (!piece.hasMoved && !isSquareAttacked(r, c, enemyTeam)) {
      const kRook = board[r][7].piece;
      if (kRook && kRook.type === "rook" && !kRook.hasMoved) {
        if (
          !board[r][5].piece && !board[r][5].crater &&
          !board[r][6].piece && !board[r][6].crater &&
          !isSquareAttacked(r, 5, enemyTeam) &&
          !isSquareAttacked(r, 6, enemyTeam)
        ) {
          moves.push({ row: r, col: 6, castle: "kingside" });
        }
      }
      const qRook = board[r][0].piece;
      if (qRook && qRook.type === "rook" && !qRook.hasMoved) {
        if (
          !board[r][1].piece && !board[r][1].crater &&
          !board[r][2].piece && !board[r][2].crater &&
          !board[r][3].piece && !board[r][3].crater &&
          !isSquareAttacked(r, 2, enemyTeam) &&
          !isSquareAttacked(r, 3, enemyTeam)
        ) {
          moves.push({ row: r, col: 2, castle: "queenside" });
        }
      }
    }
  }

  return moves;
}

function applyLaunchVelocity(piece, forceVal, aimX, aimY, spinVal) {
  const dx = aimX - piece.x;
  const dy = aimY - piece.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return false;

  const nx = dx / dist;
  const ny = dy / dist;
  const launchSpeed = forceVal * 1.5;
  piece.vx = nx * launchSpeed;
  piece.vy = ny * launchSpeed;
  piece.spin = piece.type === "bishop" ? spinVal * 0.055 : 0;
  piece.shockwaveUsed = false;
  piece.angularVel = (launchSpeed * 0.035) + (piece.type === "bishop" ? spinVal * 0.06 : 0.02);
  return true;
}

function launchPhysicsPiece(piece, forceVal, targetPt, spinVal, fromRemote = false) {
  if (!applyLaunchVelocity(piece, forceVal, targetPt.x, targetPt.y, spinVal)) return false;

  isSimulating = true;
  isRemoteAuthoritativeSim = fromRemote;
  selectedPhysicsPiece = null;
  aimPos = null;
  lastSnapshotTime = performance.now();

  if (!fromRemote) {
    sendNet({
      type: "PHYSICS_LAUNCH",
      pieceId: piece.id,
      force: forceVal,
      aimX: targetPt.x,
      aimY: targetPt.y,
      spin: spinVal,
      turn
    });
  }

  logDebug(
    `${fromRemote ? "[Remote] " : ""}Launched ${piece.team} ${piece.type} (speed ${forceVal}, spin ${piece.type === "bishop" ? spinVal : 0}).`
  );
  updatePhysicsPanel();
  updateDebugMeta();
  stepPhysics();
  return true;
}

function serializePhysicsState() {
  return physicsPieces.map((p) => ({
    id: p.id,
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    rotation: p.rotation,
    alive: p.alive
  }));
}

function applyPhysicsSnapshot(list, snapVel = true) {
  if (!Array.isArray(list)) return;
  const byId = new Map(physicsPieces.map((p) => [p.id, p]));
  for (const item of list) {
    const target = byId.get(item.id);
    if (!target) continue;
    target.x = item.x;
    target.y = item.y;
    if (snapVel) {
      target.vx = item.vx;
      target.vy = item.vy;
    }
    target.rotation = item.rotation;
    target.alive = item.alive;
  }
}

function destroyPhysicsPiece(target, attacker) {
  if (!target.alive) return;
  target.alive = false;
  target.vx = 0;
  target.vy = 0;
  logDebug(`${attacker.team} ${attacker.type} smashed ${target.team} ${target.type}!`);

  if (target.type === "king") {
    triggerGameOver(target.team, "taken in physics collision");
  }
}

function getPierceRetention(attackerType) {
  if (attackerType === "queen") return 0.54;
  if (attackerType === "rook") return 0.58;
  return 0.34;
}

function triggerKnightShockwave(knight, impactX, impactY) {
  if (knight.shockwaveUsed) return;
  knight.shockwaveUsed = true;
  const blastRadius = 115;

  for (const other of physicsPieces) {
    if (!other.alive || other === knight || other.team === knight.team) continue;
    const dx = other.x - impactX;
    const dy = other.y - impactY;
    const d = Math.hypot(dx, dy);
    if (d > 0 && d < blastRadius) {
      const push = ((blastRadius - d) / blastRadius) * 6.5;
      other.vx += (dx / d) * push;
      other.vy += (dy / d) * push;
      other.rotation += 0.35;
    }
  }
  logDebug(`Knight shockwave knocked nearby enemies back!`);
}

function stepPhysics() {
  if (gameOver) return;

  const friction = 0.986;
  let anyMoving = false;
  let kingTakenThisStep = false;

  for (const p of physicsPieces) {
    if (!p.alive) continue;

    if (p.spin !== 0 && (Math.abs(p.vx) > 0.05 || Math.abs(p.vy) > 0.05)) {
      const speedBefore = Math.hypot(p.vx, p.vy);
      const perpX = -p.vy;
      const perpY = p.vx;
      const len = Math.hypot(perpX, perpY) || 1;
      p.vx += (perpX / len) * p.spin;
      p.vy += (perpY / len) * p.spin;

      const speedAfter = Math.hypot(p.vx, p.vy) || 1;
      p.vx = (p.vx / speedAfter) * speedBefore;
      p.vy = (p.vy / speedAfter) * speedBefore;
      p.spin *= 0.992;
    }

    p.x += p.vx;
    p.y += p.vy;

    const speedNow = Math.hypot(p.vx, p.vy);
    const spinBoost = p.type === "bishop" ? p.spin * 1.6 : 0;
    p.rotation += speedNow * 0.025 + spinBoost;

    p.vx *= friction;
    p.vy *= friction;

    const wallBounce = p.type === "knight" ? 0.96 : 0.78;
    const wallBoost = p.type === "knight" ? 1.08 : 1.0;

    if (p.x - p.radius < 0) {
      p.x = p.radius;
      p.vx = Math.abs(p.vx) * wallBounce * wallBoost;
      p.vy *= wallBoost;
      p.rotation += 0.25;
    } else if (p.x + p.radius > canvas.width) {
      p.x = canvas.width - p.radius;
      p.vx = -Math.abs(p.vx) * wallBounce * wallBoost;
      p.vy *= wallBoost;
      p.rotation -= 0.25;
    }

    if (p.y - p.radius < 0) {
      p.y = p.radius;
      p.vy = Math.abs(p.vy) * wallBounce * wallBoost;
      p.vx *= wallBoost;
      p.rotation += 0.25;
    } else if (p.y + p.radius > canvas.height) {
      p.y = canvas.height - p.radius;
      p.vy = -Math.abs(p.vy) * wallBounce * wallBoost;
      p.vx *= wallBoost;
      p.rotation -= 0.25;
    }

    if (Math.hypot(p.vx, p.vy) < 0.14) {
      p.vx = 0;
      p.vy = 0;
      p.spin = 0;
    } else {
      anyMoving = true;
    }
  }

  for (let i = 0; i < physicsPieces.length; i++) {
    const a = physicsPieces[i];
    if (!a.alive) continue;

    for (let j = i + 1; j < physicsPieces.length; j++) {
      const b = physicsPieces[j];
      if (!b.alive) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const minDist = a.radius + b.radius;

      if (dist > 0 && dist < minDist) {
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        const speedA = Math.hypot(a.vx, a.vy);
        const speedB = Math.hypot(b.vx, b.vy);
        const forceA = speedA * a.mass;
        const forceB = speedB * b.mass;

        if (a.team !== b.team && speedA > speedB && forceA >= b.breakForce) {
          const wasKing = b.type === "king";
          destroyPhysicsPiece(b, a);
          a.x += nx * (overlap * 0.45);
          a.y += ny * (overlap * 0.45);
          const retain = getPierceRetention(a.type);
          a.vx *= retain;
          a.vy *= retain;
          a.rotation += 0.45;
          if (a.type === "knight") triggerKnightShockwave(a, b.x, b.y);
          if (wasKing) kingTakenThisStep = true;
          anyMoving = true;
          continue;
        }

        if (a.team !== b.team && speedB > speedA && forceB >= a.breakForce) {
          const wasKing = a.type === "king";
          destroyPhysicsPiece(a, b);
          b.x -= nx * (overlap * 0.45);
          b.y -= ny * (overlap * 0.45);
          const retain = getPierceRetention(b.type);
          b.vx *= retain;
          b.vy *= retain;
          b.rotation -= 0.45;
          if (b.type === "knight") triggerKnightShockwave(b, a.x, a.y);
          if (wasKing) kingTakenThisStep = true;
          anyMoving = true;
          continue;
        }

        const totalMass = a.mass + b.mass;
        a.x -= nx * overlap * (b.mass / totalMass);
        a.y -= ny * overlap * (b.mass / totalMass);
        b.x += nx * overlap * (a.mass / totalMass);
        b.y += ny * overlap * (a.mass / totalMass);

        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const velAlongNormal = rvx * nx + rvy * ny;

        if (velAlongNormal < 0) {
          const isKnightBounce = a.type === "knight" || b.type === "knight";
          const restitution = isKnightBounce ? 0.96 : 0.82;
          const impulse = (-(1 + restitution) * velAlongNormal) / (1 / a.mass + 1 / b.mass);

          const ix = impulse * nx;
          const iy = impulse * ny;

          a.vx -= ix / a.mass;
          a.vy -= iy / a.mass;
          b.vx += ix / b.mass;
          b.vy += iy / b.mass;

          if (a.type === "knight" && speedA > 1.2) triggerKnightShockwave(a, a.x, a.y);
          if (b.type === "knight" && speedB > 1.2) triggerKnightShockwave(b, b.x, b.y);

          a.rotation += impulse * 0.04;
          b.rotation -= impulse * 0.04;
          anyMoving = true;
        }
      }
    }
  }

  const now = performance.now();
  if (!isRemoteAuthoritativeSim && now - lastSnapshotTime >= 100) {
    lastSnapshotTime = now;
    sendNet({
      type: "PHYSICS_SNAPSHOT",
      pieces: serializePhysicsState()
    });
  }

  draw();

  if (kingTakenThisStep) {
    if (!isRemoteAuthoritativeSim) {
      sendNet({
        type: "PHYSICS_SETTLED",
        pieces: serializePhysicsState(),
        nextTurn: turn,
        gameOver: true,
        loserTeam: winnerTeam === "white" ? "black" : "white",
        reason: "taken in physics collision"
      });
    }
    return;
  }

  if (anyMoving) {
    animFrameId = requestAnimationFrame(stepPhysics);
  } else {
    animFrameId = null;
    isSimulating = false;
    const wasRemote = isRemoteAuthoritativeSim;
    isRemoteAuthoritativeSim = false;
    turn = turn === "white" ? "black" : "white";

    if (!wasRemote) {
      sendNet({
        type: "PHYSICS_SETTLED",
        pieces: serializePhysicsState(),
        nextTurn: turn,
        gameOver: false
      });
    }

    updateHUD();
    updatePhysicsPanel();
    updateDebugMeta();
    draw();
  }
}

function drawShadedHitbox(cx, cy, radius, team, isSelected) {
  if (!showShadedHitboxes && !isSelected) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  if (isSelected) {
    ctx.fillStyle = "rgba(250, 204, 21, 0.38)";
  } else {
    ctx.fillStyle = team === "white"
      ? "rgba(241, 245, 249, 0.28)"
      : "rgba(15, 23, 42, 0.32)";
  }
  ctx.fill();
  ctx.restore();
}

function drawPieceToken(piece, cx, cy, radius, rotationRad = 0) {
  const sprite = sprites[piece.team]?.[piece.type];
  if (sprite && sprite.loadedOk) {
    const size = radius * 2.1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotationRad);
    ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = piece.team === "white" ? "#f8fafc" : "#0f172a";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = piece.team === "white" ? "#0f172a" : "#e2e8f0";
  ctx.stroke();

  ctx.font = `bold ${Math.round(radius * 0.95)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = piece.team === "white" ? "#0f172a" : "#f8fafc";
  ctx.fillText(PIECE_LABELS[piece.type], 0, 1);
  ctx.restore();
}

function drawPoolAimLine(piece, targetPt) {
  const dx = targetPt.x - piece.x;
  const dy = targetPt.y - piece.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return;

  const nx = dx / dist;
  const ny = dy / dist;

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = 2.5;
  ctx.setLineDash([7, 6]);
  ctx.beginPath();
  ctx.moveTo(piece.x, piece.y);
  ctx.lineTo(targetPt.x, targetPt.y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(targetPt.x, targetPt.y, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#facc15";
  ctx.fill();

  if (piece.type === "bishop" && bishopSpin !== 0) {
    let simX = piece.x;
    let simY = piece.y;
    const launchSpd = selectedForce * 1.5;
    let simVx = nx * launchSpd;
    let simVy = ny * launchSpd;
    let simSpin = bishopSpin * 0.055;

    ctx.strokeStyle = "rgba(56, 189, 248, 0.95)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(simX, simY);

    for (let step = 0; step < 52; step++) {
      const spdBefore = Math.hypot(simVx, simVy);
      const perpX = -simVy;
      const perpY = simVx;
      const len = Math.hypot(perpX, perpY) || 1;
      simVx += (perpX / len) * simSpin;
      simVy += (perpY / len) * simSpin;

      const spdAfter = Math.hypot(simVx, simVy) || 1;
      simVx = (simVx / spdAfter) * spdBefore * 0.986;
      simVy = (simVy / spdAfter) * spdBefore * 0.986;
      simSpin *= 0.992;

      simX += simVx;
      simY += simVy;
      ctx.lineTo(simX, simY);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(simX, simY, piece.radius * 0.65, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.95)";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  let hitDist = Math.min(dist, 340);
  let hitPiece = null;

  for (const other of physicsPieces) {
    if (!other.alive || other === piece) continue;
    const ox = other.x - piece.x;
    const oy = other.y - piece.y;
    const proj = ox * nx + oy * ny;
    if (proj <= 0 || proj >= hitDist) continue;

    const closestX = piece.x + nx * proj;
    const closestY = piece.y + ny * proj;
    const perpDist = Math.hypot(other.x - closestX, other.y - closestY);
    const combinedR = piece.radius + other.radius;

    if (perpDist < combinedR) {
      const backOffset = Math.sqrt(Math.max(0, combinedR * combinedR - perpDist * perpDist));
      const tHit = proj - backOffset;
      if (tHit > 0 && tHit < hitDist) {
        hitDist = tHit;
        hitPiece = other;
      }
    }
  }

  const ghostX = piece.x + nx * hitDist;
  const ghostY = piece.y + ny * hitDist;

  ctx.beginPath();
  ctx.arc(ghostX, ghostY, piece.radius, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
  ctx.lineWidth = 2;
  ctx.stroke();

  if (hitPiece) {
    const cnx = (hitPiece.x - ghostX) / (piece.radius + hitPiece.radius);
    const cny = (hitPiece.y - ghostY) / (piece.radius + hitPiece.radius);
    ctx.beginPath();
    ctx.moveTo(hitPiece.x, hitPiece.y);
    ctx.lineTo(hitPiece.x + cnx * 65, hitPiece.y + cny * 65);
    ctx.strokeStyle = "rgba(250, 204, 21, 0.9)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.restore();
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = c * TILE_SIZE;
      const y = r * TILE_SIZE;
      const isLight = (r + c) % 2 === 0;

      ctx.fillStyle = isLight ? "#cbd5e1" : "#475569";
      ctx.fillRect(x, y, TILE_SIZE, TILE_SIZE);

      if (currentMode !== "Physics" && selected && selected.row === r && selected.col === c) {
        ctx.fillStyle = "rgba(250, 204, 21, 0.55)";
        ctx.fillRect(x, y, TILE_SIZE, TILE_SIZE);
      }

      if (currentMode !== "Physics") {
        const piece = board[r][c].piece;
        if (piece) {
          drawPieceToken(piece, x + TILE_SIZE / 2, y + TILE_SIZE / 2, TILE_SIZE * 0.34, 0);
        }
      }
    }
  }

  if (currentMode === "Physics") {
    if (selectedPhysicsPiece && selectedPhysicsPiece.alive) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(
        selectedPhysicsPiece.x,
        selectedPhysicsPiece.y,
        selectedPhysicsPiece.radius * 1.22,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = "rgba(250, 204, 21, 0.45)";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "rgba(250, 204, 21, 0.95)";
      ctx.stroke();
      ctx.restore();
    }

    for (const p of physicsPieces) {
      if (!p.alive) continue;
      const isSel = p === selectedPhysicsPiece;
      drawShadedHitbox(p.x, p.y, p.radius, p.team, isSel);
      drawPieceToken(p, p.x, p.y, p.radius * 0.78, p.rotation);
    }

    if (
      selectedPhysicsPiece &&
      selectedPhysicsPiece.alive &&
      aimPos &&
      !isSimulating &&
      !gameOver &&
      canControlTeam(turn)
    ) {
      drawPoolAimLine(selectedPhysicsPiece, aimPos);
    }
  } else {
    for (const move of validMoves) {
      ctx.beginPath();
      ctx.arc(
        move.col * TILE_SIZE + TILE_SIZE / 2,
        move.row * TILE_SIZE + TILE_SIZE / 2,
        11,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = move.castle || move.isEnPassant
        ? "rgba(56, 189, 248, 0.9)"
        : "rgba(34, 197, 94, 0.85)";
      ctx.fill();
    }
  }
}

function updateHUD() {
  modeLabel.textContent = `Mode: ${currentMode}`;
  turnLabel.textContent = `Turn: ${turn[0].toUpperCase() + turn.slice(1)}`;
}

function getCanvasPoint(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height)
  };
}

canvas.addEventListener("mousemove", (e) => {
  if (gameOver || currentMode !== "Physics" || !selectedPhysicsPiece || isSimulating) return;
  if (!canControlTeam(turn)) return;
  aimPos = getCanvasPoint(e);
  draw();
});

canvas.addEventListener("click", (e) => {
  if (gameOver) return;
  if (!canControlTeam(turn)) return;

  const pt = getCanvasPoint(e);

  if (currentMode === "Physics") {
    if (isSimulating) return;

    const clickedPiece = physicsPieces.find(
      (p) => p.alive && Math.hypot(p.x - pt.x, p.y - pt.y) <= p.radius * 1.15
    );

    if (selectedPhysicsPiece && (!clickedPiece || clickedPiece.team !== turn)) {
      launchPhysicsPiece(selectedPhysicsPiece, selectedForce, pt, bishopSpin, false);
      return;
    }

    if (clickedPiece && clickedPiece.team === turn) {
      selectedPhysicsPiece = clickedPiece;
      const spec = PHYSICS_SPECS[clickedPiece.type];
      selectedForce = Math.min(Math.max(selectedForce, spec.minForce), spec.maxForce);
      aimPos = pt;
      logDebug(`Selected ${clickedPiece.team} ${clickedPiece.type} (force ${spec.minForce}-${spec.maxForce}).`);
      updatePhysicsPanel();
      draw();
    } else {
      selectedPhysicsPiece = null;
      aimPos = null;
      updatePhysicsPanel();
      draw();
    }
    return;
  }

  const col = Math.floor(pt.x / TILE_SIZE);
  const row = Math.floor(pt.y / TILE_SIZE);
  if (!inBounds(row, col)) return;

  const chosenMove = validMoves.find((m) => m.row === row && m.col === col);
  if (selected && chosenMove) {
    const fromRow = selected.row;
    const fromCol = selected.col;
    executeBoardMove(fromRow, fromCol, row, col, chosenMove, false);
    return;
  }

  const clickedPiece = board[row][col].piece;
  if (clickedPiece && clickedPiece.team === turn) {
    selected = { row, col };
    validMoves = getValidMoves(row, col);
  } else {
    selected = null;
    validMoves = [];
  }
  draw();
});

function executeBoardMove(fromRow, fromCol, toRow, toCol, chosenMove, fromRemote) {
  const movingPiece = board[fromRow][fromCol].piece;
  if (!movingPiece) return;
  const capturedPiece = board[toRow][toCol].piece;

  if (chosenMove?.isEnPassant && enPassantTarget) {
    const epPiece = board[enPassantTarget.pawnRow][enPassantTarget.pawnCol].piece;
    board[enPassantTarget.pawnRow][enPassantTarget.pawnCol].piece = null;
    if (epPiece && epPiece.type === "king") {
      if (!fromRemote) sendNet({ type: "BOARD_MOVE", fromRow, fromCol, toRow, toCol, move: chosenMove });
      triggerGameOver(epPiece.team, "captured en passant");
      return;
    }
  }

  if (chosenMove?.castle === "kingside") {
    const rook = board[toRow][7].piece;
    board[toRow][5].piece = rook;
    board[toRow][7].piece = null;
    if (rook) rook.hasMoved = true;
  } else if (chosenMove?.castle === "queenside") {
    const rook = board[toRow][0].piece;
    board[toRow][3].piece = rook;
    board[toRow][0].piece = null;
    if (rook) rook.hasMoved = true;
  }

  board[toRow][toCol].piece = movingPiece;
  board[fromRow][fromCol].piece = null;
  movingPiece.hasMoved = true;

  if (chosenMove?.isDoublePawn) {
    const midRow = (fromRow + toRow) / 2;
    enPassantTarget = { row: midRow, col: toCol, pawnRow: toRow, pawnCol: toCol };
  } else {
    enPassantTarget = null;
  }

  selected = null;
  validMoves = [];

  if (!fromRemote) {
    sendNet({ type: "BOARD_MOVE", fromRow, fromCol, toRow, toCol, move: chosenMove });
  }

  if (capturedPiece && capturedPiece.type === "king") {
    triggerGameOver(capturedPiece.team, "captured");
    return;
  }

  turn = turn === "white" ? "black" : "white";
  updateHUD();
  updatePhysicsPanel();
  draw();
}

function handlePeerMessage(msg) {
  if (msg.type === "MODE_CHANGE") {
    selectMode(msg.mode, true);
    return;
  }

  if (msg.type === "RESET_BOARD") {
    if (msg.mode && msg.mode !== currentMode) {
      currentMode = msg.mode;
      modeItems.forEach((el) => el.classList.toggle("active", el.dataset.mode === msg.mode));
    }
    initBoard();
    return;
  }

  if (msg.type === "BOARD_MOVE") {
    executeBoardMove(msg.fromRow, msg.fromCol, msg.toRow, msg.toCol, msg.move, true);
    return;
  }

  if (msg.type === "PHYSICS_LAUNCH") {
    const piece = physicsPieces.find((p) => p.id === msg.pieceId);
    if (!piece) return;
    if (msg.turn) turn = msg.turn;
    updateHUD();
    launchPhysicsPiece(piece, msg.force, { x: msg.aimX, y: msg.aimY }, msg.spin, true);
    return;
  }

  if (msg.type === "PHYSICS_SNAPSHOT") {
    if (!gameOver) {
      applyPhysicsSnapshot(msg.pieces, false);
      draw();
    }
    return;
  }

  if (msg.type === "PHYSICS_SETTLED") {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    applyPhysicsSnapshot(msg.pieces, true);
    for (const p of physicsPieces) {
      p.vx = 0;
      p.vy = 0;
      p.spin = 0;
    }
    isSimulating = false;
    isRemoteAuthoritativeSim = false;
    if (msg.nextTurn) turn = msg.nextTurn;

    if (msg.gameOver) {
      triggerGameOver(msg.loserTeam || "white", msg.reason || "taken in physics collision");
    } else {
      updateHUD();
      updatePhysicsPanel();
      updateDebugMeta();
      draw();
    }
  }
}

forceSlider.addEventListener("input", () => {
  selectedForce = Number(forceSlider.value);
  updatePhysicsPanel();
  draw();
});

spinSlider.addEventListener("input", () => {
  bishopSpin = Number(spinSlider.value);
  updatePhysicsPanel();
  draw();
});

debugToggleBtn.addEventListener("click", () => {
  debugPanel.classList.toggle("hidden");
  updateDebugMeta();
});

toggleHitboxBtn.addEventListener("click", () => {
  showShadedHitboxes = !showShadedHitboxes;
  toggleHitboxBtn.textContent = `Shaded Hitboxes: ${showShadedHitboxes ? "ON" : "OFF"}`;
  logDebug(`Shaded hitboxes ${showShadedHitboxes ? "enabled" : "hidden"}.`);
  draw();
});

stepFrameBtn.addEventListener("click", () => {
  if (currentMode !== "Physics" || gameOver) return;
  isSimulating = false;
  stepPhysics();
  logDebug("Stepped 1 physics frame.");
});

forceTurnBtn.addEventListener("click", () => {
  if (gameOver) return;
  isSimulating = false;
  isRemoteAuthoritativeSim = false;
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  selectedPhysicsPiece = null;
  aimPos = null;
  turn = turn === "white" ? "black" : "white";
  updateHUD();
  updatePhysicsPanel();
  logDebug(`Forced turn switch to ${turn}.`);
  draw();
});

closeSidebarBtn.addEventListener("click", () => sidebar.classList.add("collapsed"));
openSidebarBtn.addEventListener("click", () => sidebar.classList.toggle("collapsed"));

function selectMode(modeName, fromRemote = false) {
  currentMode = modeName;
  modeItems.forEach((el) => el.classList.toggle("active", el.dataset.mode === modeName));
  if (!fromRemote) {
    sendNet({ type: "MODE_CHANGE", mode: modeName });
  }
  initBoard();
}

modeItems.forEach((item) => {
  item.addEventListener("click", () => {
    selectMode(item.dataset.mode, false);
  });
});

resetBtn.addEventListener("click", () => {
  initBoard();
  sendNet({ type: "RESET_BOARD", mode: currentMode });
});

updateNetUI("Ready to host or join");
initBoard();