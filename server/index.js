import express from "express";
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");
const contentPath = join(rootDir, "data", "game-content.json");
const stateDir = process.env.STATE_DIR || join(rootDir, "state");
const statePath = join(stateDir, "game-state.json");
const logPath = join(stateDir, "events.log");
const gameContent = JSON.parse(readFileSync(contentPath, "utf8"));
const appVersion = "sync-state-v4-final";
const instanceId = crypto.randomUUID();

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*"
  }
});

app.disable("etag");

const maxPlayers = 6;

function summarizeState(nextState = state) {
  return {
    players: nextState.players.map((player) => `${player.name}:${player.score}`),
    playerCount: nextState.players.length,
    activeRoundId: nextState.activeRoundId,
    activeCardId: nextState.activeCardId,
    answerVisible: nextState.answerVisible,
    buzzedPlayerId: nextState.buzzedPlayerId,
    finalActive: Boolean(nextState.final?.active),
    finalRoundId: nextState.final?.roundId || null,
    finalWagerCount: Object.keys(nextState.final?.wagers || {}).length,
    finalScored: Boolean(nextState.final?.scored),
    usedCardCount: nextState.usedCardIds.length,
    revision: nextState.revision || 0
  };
}

function logEvent(type, details = {}) {
  const entry = {
    at: new Date().toISOString(),
    type,
    instanceId,
    appVersion,
    ...details
  };

  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  } catch (error) {
    console.warn(`Could not write event log: ${error.message}`);
  }

  console.log(JSON.stringify(entry));
}

function readSavedState() {
  try {
    if (!existsSync(statePath)) return {};
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
}

function createInitialState(savedState = {}) {
  const nextState = {
    content: gameContent,
    players: Array.isArray(savedState.players)
      ? savedState.players.map((player) => ({ ...player, connected: false, socketId: null }))
      : [],
    activeRoundId: savedState.activeRoundId || gameContent.rounds[0].id,
    activeCardId: savedState.activeCardId || null,
    answerVisible: Boolean(savedState.answerVisible),
    buzzedPlayerId: savedState.buzzedPlayerId || null,
    usedCardIds: Array.isArray(savedState.usedCardIds) ? savedState.usedCardIds : [],
    final: createFinalState(savedState.final),
    revision: Number(savedState.revision) || 0
  };
  return normalizeState(nextState);
}

const state = createInitialState(readSavedState());

function createFinalState(savedFinal = {}) {
  return {
    active: Boolean(savedFinal.active),
    roundId: savedFinal.roundId || null,
    clueVisible: Boolean(savedFinal.clueVisible),
    answerVisible: Boolean(savedFinal.answerVisible),
    wagers: savedFinal.wagers && typeof savedFinal.wagers === "object" ? savedFinal.wagers : {},
    results: savedFinal.results && typeof savedFinal.results === "object" ? savedFinal.results : {},
    scored: Boolean(savedFinal.scored)
  };
}

function getFinalClue() {
  if (Array.isArray(gameContent.finalJeopardy)) {
    return gameContent.finalJeopardy[0] || null;
  }
  return gameContent.finalJeopardy || null;
}

function normalizeState(nextState = state) {
  const roundExists = gameContent.rounds.some((round) => round.id === nextState.activeRoundId);
  if (!roundExists) {
    nextState.activeRoundId = gameContent.rounds[0].id;
  }

  if (nextState.activeCardId && !getCardFromContent(nextState.activeCardId)) {
    nextState.activeCardId = null;
    nextState.answerVisible = false;
  }

  if (!nextState.activeCardId) {
    nextState.answerVisible = false;
    nextState.buzzedPlayerId = null;
  }

  if (nextState.buzzedPlayerId && !nextState.players.some((player) => player.id === nextState.buzzedPlayerId)) {
    nextState.buzzedPlayerId = null;
  }

  nextState.usedCardIds = [...new Set(nextState.usedCardIds.filter((cardId) => getCardFromContent(cardId)))];
  nextState.final = createFinalState(nextState.final);
  if (nextState.final.active && !getFinalClue()) {
    nextState.final = createFinalState();
  }

  nextState.final.wagers = Object.fromEntries(
    Object.entries(nextState.final.wagers).filter(([playerId]) => nextState.players.some((player) => player.id === playerId))
  );
  nextState.final.results = Object.fromEntries(
    Object.entries(nextState.final.results).filter(([playerId]) => nextState.players.some((player) => player.id === playerId))
  );
  return nextState;
}

function saveState() {
  try {
    mkdirSync(stateDir, { recursive: true });
    const { content, ...stateToSave } = state;
    writeFileSync(statePath, JSON.stringify(stateToSave, null, 2));
  } catch (error) {
    console.warn(`Could not save game state: ${error.message}`);
  }
}

function resetToNewGame({ keepPlayers }) {
  state.players = keepPlayers ? state.players.map((player) => ({ ...player, score: 0 })) : [];
  state.activeRoundId = gameContent.rounds[0].id;
  state.activeCardId = null;
  state.answerVisible = false;
  state.buzzedPlayerId = null;
  state.usedCardIds = [];
  state.final = createFinalState();
}

function publicState() {
  normalizeState();
  return {
    ...state,
    appVersion,
    instanceId,
    serverTime: new Date().toISOString(),
    finalClue: state.final.active ? getFinalClue() : null,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      score: player.score,
      connected: player.connected
    }))
  };
}

function emitState() {
  normalizeState();
  state.revision = (state.revision || 0) + 1;
  saveState();
  io.emit("state", publicState());
}

function getCardFromContent(cardId) {
  for (const round of gameContent.rounds) {
    for (const category of round.categories) {
      const card = category.cards.find((item) => item.id === cardId);
      if (card) return card;
    }
  }
  return null;
}

function getCard(cardId) {
  return getCardFromContent(cardId);
}

function joinPlayer(name, socketId = null) {
  const cleanName = String(name || "").trim().slice(0, 24);
  if (!cleanName) {
    logEvent("join-rejected", { reason: "empty-name", state: summarizeState() });
    return { ok: false, message: "Enter a player name." };
  }

  const existing = state.players.find((player) => player.name.toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    const before = summarizeState();
    existing.socketId = socketId ?? existing.socketId;
    existing.connected = true;
    emitState();
    logEvent("join-existing", { name: cleanName, playerId: existing.id, before, after: summarizeState() });
    return { ok: true, playerId: existing.id };
  }

  if (state.players.length >= maxPlayers) {
    logEvent("join-rejected", { reason: "max-players", name: cleanName, state: summarizeState() });
    return { ok: false, message: "This game already has 6 players." };
  }

  const before = summarizeState();
  const player = {
    id: crypto.randomUUID(),
    socketId,
    name: cleanName,
    score: 0,
    connected: true
  };
  state.players.push(player);
  emitState();
  logEvent("join-new", { name: cleanName, playerId: player.id, before, after: summarizeState() });
  return { ok: true, playerId: player.id };
}

function runAction(type, payload = {}) {
  let changed = false;
  const before = summarizeState();
  let ignoredReason = "";

  switch (type) {
    case "buzz": {
      const player = state.players.find((item) => item.id === payload.playerId);
      if (!player) {
        ignoredReason = "player-not-found";
        break;
      }
      if (state.buzzedPlayerId) {
        ignoredReason = "already-buzzed";
        break;
      }
      player.connected = true;
      state.buzzedPlayerId = player.id;
      changed = true;
      break;
    }
    case "claim-player": {
      const player = state.players.find((item) => item.id === payload.playerId);
      if (!player) {
        ignoredReason = "player-not-found";
        break;
      }
      player.connected = true;
      changed = true;
      break;
    }
    case "select-round": {
      if (!state.content.rounds.some((round) => round.id === payload.roundId)) {
        ignoredReason = "round-not-found";
        break;
      }
      state.activeRoundId = payload.roundId;
      state.activeCardId = null;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      state.final = createFinalState();
      changed = true;
      break;
    }
    case "select-card": {
      if (!getCard(payload.cardId)) {
        ignoredReason = "card-not-found";
        break;
      }
      if (state.usedCardIds.includes(payload.cardId)) {
        ignoredReason = "card-used";
        break;
      }
      state.activeCardId = payload.cardId;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "show-answer": {
      if (!state.activeCardId) {
        ignoredReason = "no-active-card";
        break;
      }
      state.answerVisible = true;
      changed = true;
      break;
    }
    case "close-card": {
      state.activeCardId = null;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "mark-used": {
      if (!getCard(payload.cardId)) {
        ignoredReason = "card-not-found";
        break;
      }
      if (!state.usedCardIds.includes(payload.cardId)) {
        state.usedCardIds.push(payload.cardId);
      }
      state.activeCardId = null;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "clear-buzz": {
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "adjust-score": {
      const player = state.players.find((item) => item.id === payload.playerId);
      const numericAmount = Number(payload.amount);
      if (!player) {
        ignoredReason = "player-not-found";
        break;
      }
      if (Number.isNaN(numericAmount)) {
        ignoredReason = "invalid-amount";
        break;
      }
      player.score += numericAmount;
      changed = true;
      break;
    }
    case "award-buzzed": {
      const player = state.players.find((item) => item.id === state.buzzedPlayerId);
      const card = getCard(state.activeCardId);
      if (!player) {
        ignoredReason = "buzzed-player-not-found";
        break;
      }
      if (!card) {
        ignoredReason = "active-card-not-found";
        break;
      }
      player.score += card.points;
      if (!state.usedCardIds.includes(card.id)) {
        state.usedCardIds.push(card.id);
      }
      state.activeCardId = null;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "penalize-buzzed": {
      const player = state.players.find((item) => item.id === state.buzzedPlayerId);
      const card = getCard(state.activeCardId);
      if (!player) {
        ignoredReason = "buzzed-player-not-found";
        break;
      }
      if (!card) {
        ignoredReason = "active-card-not-found";
        break;
      }
      player.score -= card.points;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "reopen-current-card": {
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      changed = true;
      break;
    }
    case "reset-game": {
      resetToNewGame({ keepPlayers: true });
      changed = true;
      break;
    }
    case "clear-room": {
      resetToNewGame({ keepPlayers: false });
      changed = true;
      break;
    }
    case "start-final": {
      if (!getFinalClue()) {
        ignoredReason = "final-not-found";
        break;
      }
      state.activeCardId = null;
      state.answerVisible = false;
      state.buzzedPlayerId = null;
      state.final = createFinalState({ active: true });
      changed = true;
      break;
    }
    case "cancel-final": {
      state.final = createFinalState();
      changed = true;
      break;
    }
    case "submit-final-wager": {
      const player = state.players.find((item) => item.id === payload.playerId);
      if (!player) {
        ignoredReason = "player-not-found";
        break;
      }
      if (!state.final.active || state.final.clueVisible) {
        ignoredReason = "final-not-accepting-wagers";
        break;
      }
      const maxWager = Math.max(0, player.score);
      const wager = Math.floor(Number(payload.wager));
      if (Number.isNaN(wager) || wager < 0 || wager > maxWager) {
        ignoredReason = "invalid-wager";
        break;
      }
      state.final.wagers[player.id] = wager;
      player.connected = true;
      changed = true;
      break;
    }
    case "show-final-clue": {
      if (!state.final.active) {
        ignoredReason = "final-not-active";
        break;
      }
      const allWagersIn = state.players.length > 0 && state.players.every((player) => Object.hasOwn(state.final.wagers, player.id));
      if (!allWagersIn) {
        ignoredReason = "waiting-for-wagers";
        break;
      }
      state.final.clueVisible = true;
      changed = true;
      break;
    }
    case "show-final-answer": {
      if (!state.final.active || !state.final.clueVisible) {
        ignoredReason = "final-clue-not-visible";
        break;
      }
      state.final.answerVisible = true;
      changed = true;
      break;
    }
    case "set-final-result": {
      const player = state.players.find((item) => item.id === payload.playerId);
      if (!player) {
        ignoredReason = "player-not-found";
        break;
      }
      if (!state.final.active || !state.final.clueVisible || state.final.scored) {
        ignoredReason = "final-not-scoring";
        break;
      }
      state.final.results[player.id] = Boolean(payload.correct);
      changed = true;
      break;
    }
    case "score-final": {
      if (!state.final.active || !state.final.clueVisible || state.final.scored) {
        ignoredReason = "final-not-ready";
        break;
      }
      const allWagersIn = state.players.length > 0 && state.players.every((player) => Object.hasOwn(state.final.wagers, player.id));
      if (!allWagersIn) {
        ignoredReason = "waiting-for-wagers";
        break;
      }
      state.players = state.players.map((player) => {
        const wager = Number(state.final.wagers[player.id]) || 0;
        const correct = Boolean(state.final.results[player.id]);
        return {
          ...player,
          score: correct ? player.score + wager : player.score - wager
        };
      });
      state.final.scored = true;
      state.final.answerVisible = true;
      changed = true;
      break;
    }
    default:
      logEvent("action-unknown", { action: type, payload, before });
      return false;
  }

  if (changed) {
    emitState();
    logEvent("action", { action: type, payload, before, after: summarizeState() });
  } else {
    logEvent("action-ignored", { action: type, payload, reason: ignoredReason || "no-change", before, after: summarizeState() });
  }
  return changed;
}

app.use(express.json());

app.use((request, _response, next) => {
  if (!request.path.startsWith("/api/state")) {
    logEvent("request", {
      method: request.method,
      path: request.path,
      query: request.query,
      userAgent: request.get("user-agent"),
      ip: request.ip
    });
  }
  next();
});

app.get("/api/state", (_request, response) => {
  response.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  response.set("Pragma", "no-cache");
  response.set("Expires", "0");
  response.json(publicState());
});

app.get("/api/debug", (_request, response) => {
  response.set("Cache-Control", "no-store");
  let logLines = [];
  try {
    logLines = readFileSync(logPath, "utf8").trim().split(/\r?\n/).slice(-200);
  } catch {
    logLines = [];
  }
  response.json({
    appVersion,
    instanceId,
    statePath,
    logPath,
    state: publicState(),
    recentEvents: logLines.map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    })
  });
});

app.post("/api/client-event", (request, response) => {
  logEvent("client-event", {
    event: request.body?.event,
    clientId: request.body?.clientId,
    path: request.body?.path,
    playerId: request.body?.playerId,
    details: request.body?.details,
    userAgent: request.get("user-agent"),
    state: summarizeState()
  });
  response.set("Cache-Control", "no-store");
  response.json({ ok: true });
});

app.post("/api/join", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.json(joinPlayer(request.body?.name));
});

app.post("/api/action", (request, response) => {
  const changed = runAction(request.body?.type, request.body?.payload);
  response.set("Cache-Control", "no-store");
  response.json({ ok: Boolean(changed), state: publicState() });
});

io.on("connection", (socket) => {
  socket.emit("state", publicState());

  socket.on("join-player", (name, callback) => {
    callback?.(joinPlayer(name, socket.id));
  });

  socket.on("buzz", (playerId) => {
    runAction("buzz", { playerId });
  });

  socket.on("select-round", (roundId) => {
    runAction("select-round", { roundId });
  });

  socket.on("select-card", (cardId) => {
    runAction("select-card", { cardId });
  });

  socket.on("show-answer", () => {
    runAction("show-answer");
  });

  socket.on("close-card", () => {
    runAction("close-card");
  });

  socket.on("mark-used", (cardId) => {
    runAction("mark-used", { cardId });
  });

  socket.on("clear-buzz", () => {
    runAction("clear-buzz");
  });

  socket.on("adjust-score", ({ playerId, amount }) => {
    runAction("adjust-score", { playerId, amount });
  });

  socket.on("award-buzzed", () => {
    runAction("award-buzzed");
  });

  socket.on("penalize-buzzed", () => {
    runAction("penalize-buzzed");
  });

  socket.on("reopen-current-card", () => {
    runAction("reopen-current-card");
  });

  socket.on("reset-game", () => {
    runAction("reset-game");
  });

  socket.on("clear-room", () => {
    runAction("clear-room");
  });

  socket.on("disconnect", () => {
    const player = state.players.find((item) => item.socketId === socket.id);
    if (!player) return;
    player.connected = false;
    if (state.buzzedPlayerId === player.id) {
      state.buzzedPlayerId = null;
    }
    emitState();
  });
});

app.use(express.static(join(rootDir, "public"), {
  etag: false,
  maxAge: 0,
  setHeaders(response) {
    response.setHeader("Cache-Control", "no-store");
  }
}));

app.use(express.static(join(rootDir, "dist"), {
  etag: false,
  maxAge: 0,
  setHeaders(response) {
    response.setHeader("Cache-Control", "no-store");
  }
}));

app.get("*", (_request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(join(rootDir, "dist", "index.html"));
});

const port = Number(process.env.PORT || 3000);
httpServer.listen(port, "0.0.0.0", () => {
  logEvent("server-start", { port, statePath, logPath, state: summarizeState() });
  console.log(`Gayme Show running on http://0.0.0.0:${port}`);
});
