import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, ChevronLeft, Eye, EyeOff, Gift, Monitor, RotateCcw, UserRound, X } from "lucide-react";
import "./styles.css";

function getClientId() {
  const existing = localStorage.getItem("gayme-client-id");
  if (existing) return existing;
  const nextClientId = crypto.randomUUID();
  localStorage.setItem("gayme-client-id", nextClientId);
  return nextClientId;
}

const clientId = getClientId();

async function requestJson(url, options) {
  const response = await fetch(url, { cache: "no-store", ...options });
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json();
}

function logClientEvent(event, details = {}) {
  const payload = JSON.stringify({
    event,
    clientId,
    path: window.location.pathname,
    playerId: localStorage.getItem("jeopardy-player-id") || "",
    details
  });

  if (navigator.sendBeacon) {
    navigator.sendBeacon("/api/client-event", new Blob([payload], { type: "application/json" }));
    return;
  }

  fetch("/api/client-event", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: payload,
    keepalive: true
  }).catch(() => {});
}

async function sendAction(type, payload) {
  logClientEvent("action-click", { type, payload });
  const result = await requestJson("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type, payload })
  });
  if (result?.state) {
    window.dispatchEvent(new CustomEvent("game-state", { detail: result.state }));
  }
  logClientEvent("action-result", {
    type,
    ok: result?.ok,
    revision: result?.state?.revision,
    players: result?.state?.players?.map((player) => `${player.name}:${player.score}`),
    activeCardId: result?.state?.activeCardId,
    buzzedPlayerId: result?.state?.buzzedPlayerId
  });
  return result;
}

function useGameState() {
  const [gameState, setGameState] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let active = true;
    logClientEvent("page-load", { appPath: window.location.pathname });

    function reportVisibility() {
      logClientEvent("visibility-change", { visibilityState: document.visibilityState });
    }

    function reportBeforeUnload() {
      logClientEvent("before-unload", { appPath: window.location.pathname });
    }

    function applyState(event) {
      if (active) {
        setGameState(event.detail);
        setConnected(true);
      }
    }

    async function refreshState() {
      try {
        const nextState = await requestJson(`/api/state?t=${Date.now()}`);
        if (active) setGameState(nextState);
        if (active) setConnected(true);
      } catch {
        if (active) setConnected(false);
      }
    }

    window.addEventListener("game-state", applyState);
    document.addEventListener("visibilitychange", reportVisibility);
    window.addEventListener("beforeunload", reportBeforeUnload);
    refreshState();
    const pollId = window.setInterval(refreshState, 500);

    return () => {
      active = false;
      window.clearInterval(pollId);
      window.removeEventListener("game-state", applyState);
      document.removeEventListener("visibilitychange", reportVisibility);
      window.removeEventListener("beforeunload", reportBeforeUnload);
    };
  }, []);

  return { gameState, connected };
}

function findActiveCard(gameState) {
  if (!gameState?.activeCardId) return null;
  for (const round of gameState.content.rounds) {
    for (const category of round.categories) {
      const card = category.cards.find((item) => item.id === gameState.activeCardId);
      if (card) return { ...card, categoryName: category.name, roundName: round.name };
    }
  }
  return null;
}

function getActiveRound(gameState) {
  return gameState?.content.rounds.find((round) => round.id === gameState.activeRoundId) ?? gameState?.content.rounds[0];
}

function App() {
  const { gameState, connected } = useGameState();
  const path = window.location.pathname;

  if (!gameState) {
    return <Loading />;
  }

  if (path.startsWith("/admin")) return <AdminPage gameState={gameState} connected={connected} />;
  if (path.startsWith("/player")) return <PlayerPage gameState={gameState} connected={connected} />;
  return <DisplayPage gameState={gameState} connected={connected} />;
}

function Loading() {
  return (
    <main className="app-shell centered">
      <div className="loading-mark">GS</div>
    </main>
  );
}

function DisplayPage({ gameState, connected }) {
  const activeCard = findActiveCard(gameState);
  return (
    <main className="app-shell">
      <TopBar gameState={gameState} connected={connected} />
      {activeCard ? (
        <ClueStage gameState={gameState} card={activeCard} isAdmin={false} />
      ) : (
        <Board gameState={gameState} readOnly />
      )}
      <ScoreStrip gameState={gameState} />
    </main>
  );
}

function AdminPage({ gameState, connected }) {
  const activeCard = findActiveCard(gameState);
  return (
    <main className="app-shell admin-shell">
      <TopBar gameState={gameState} isAdmin connected={connected} />
      {activeCard ? (
        <ClueStage gameState={gameState} card={activeCard} isAdmin />
      ) : (
        <Board gameState={gameState} onCardSelect={(card) => sendAction("select-card", { cardId: card.id })} />
      )}
      <ScoreStrip gameState={gameState} isAdmin />
      <AdminPanel gameState={gameState} activeCard={activeCard} />
    </main>
  );
}

function PlayerPage({ gameState, connected }) {
  const [name, setName] = useState("");
  const [playerId, setPlayerId] = useState(localStorage.getItem("jeopardy-player-id") || "");
  const [error, setError] = useState("");
  const player = gameState.players.find((item) => item.id === playerId);
  const buzzedPlayer = gameState.players.find((item) => item.id === gameState.buzzedPlayerId);
  const activeCard = findActiveCard(gameState);

  useEffect(() => {
    if (player?.id) {
      sendAction("claim-player", { playerId: player.id });
    }
  }, [player?.id]);

  async function joinGame(event) {
    event.preventDefault();
    try {
      const response = await requestJson("/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      });
      if (!response?.ok) {
        setError(response?.message || "Could not join.");
        return;
      }
      localStorage.setItem("jeopardy-player-id", response.playerId);
      setPlayerId(response.playerId);
      setError("");
      logClientEvent("join-result", { ok: true, playerId: response.playerId, name });
      const nextState = await requestJson(`/api/state?t=${Date.now()}`);
      window.dispatchEvent(new CustomEvent("game-state", { detail: nextState }));
    } catch {
      logClientEvent("join-result", { ok: false, name });
      setError("Could not reach the game server.");
    }
  }

  if (!player) {
    return (
      <main className="app-shell player-entry">
        <section className="entry-panel">
          <div className="brand-lockup">
            <span>GS</span>
            <strong>Join Gayme Show</strong>
          </div>
          <form onSubmit={joinGame} className="join-form">
            <label htmlFor="player-name">Player name</label>
            <input id="player-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={24} autoFocus />
            {error ? <p className="form-error">{error}</p> : null}
            <button className="primary-action" type="submit">
              <UserRound size={18} />
              Join Game
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell player-shell">
      <TopBar gameState={gameState} connected={connected} />
      {activeCard ? <ClueStage gameState={gameState} card={activeCard} isAdmin={false} /> : <Board gameState={gameState} readOnly />}
      <section className="buzzer-panel">
        <button
          className={`buzzer-button ${gameState.buzzedPlayerId === player.id ? "is-active" : ""}`}
          disabled={Boolean(gameState.buzzedPlayerId)}
          onClick={() => sendAction("buzz", { playerId: player.id })}
        >
          {gameState.buzzedPlayerId === player.id ? "You buzzed first" : gameState.buzzedPlayerId ? `${buzzedPlayer?.name || "Someone"} buzzed` : "Buzz In"}
        </button>
      </section>
      <ScoreStrip gameState={gameState} currentPlayerId={player.id} />
    </main>
  );
}

function TopBar({ gameState, isAdmin = false, connected = false }) {
  const activeRound = getActiveRound(gameState);
  return (
    <header className="top-bar">
      <a className="brand" href="/">
        <LogoMark />
        <strong>{gameState.content.title}</strong>
      </a>
      <div className="round-tabs" role="tablist" aria-label="Rounds">
        {gameState.content.rounds.map((round) => (
          <button
            key={round.id}
            className={round.id === activeRound.id ? "active" : ""}
            onClick={() => isAdmin && sendAction("select-round", { roundId: round.id })}
            disabled={!isAdmin}
          >
            {round.name}
          </button>
        ))}
      </div>
      <nav className="page-links">
        <span className={`connection-pill ${connected ? "online" : "polling"}`}>{connected ? "Synced" : "Offline"}</span>
        <span className="version-pill">{gameState.appVersion || "old-sync"}</span>
        <a href="/admin">Admin</a>
        <a href="/player">Player</a>
      </nav>
    </header>
  );
}

function LogoMark() {
  const [logoFailed, setLogoFailed] = useState(false);
  const [logoSrc] = useState(() => `/logo.png?t=${Date.now()}`);

  if (logoFailed) {
    return <span className="fallback-logo">GS</span>;
  }

  return <img className="game-logo" src={logoSrc} alt="Gayme Show logo" onError={() => setLogoFailed(true)} />;
}

function Board({ gameState, onCardSelect, readOnly = false }) {
  const activeRound = getActiveRound(gameState);
  return (
    <section className="board" aria-label={`${activeRound.name} board`}>
      {activeRound.categories.map((category) => (
        <div className="category-column" key={category.id}>
          <div className="category-title">{category.name}</div>
          {category.cards.map((card) => {
            const used = gameState.usedCardIds.includes(card.id);
            return (
              <button
                key={card.id}
                className={`point-card ${used ? "used" : ""}`}
                disabled={used || readOnly}
                onClick={() => onCardSelect?.(card)}
              >
                {used ? "" : card.points}
              </button>
            );
          })}
        </div>
      ))}
    </section>
  );
}

function ClueStage({ gameState, card, isAdmin }) {
  return (
    <section className="clue-stage">
      <div className="clue-meta">
        <span>{card.roundName}</span>
        <strong>{card.categoryName}</strong>
        <span>{card.points}</span>
      </div>
      <div className="clue-copy">{gameState.answerVisible ? card.answer : card.hint}</div>
      {isAdmin ? (
        <div className="stage-controls">
          <button onClick={() => sendAction("close-card")}>
            <ChevronLeft size={18} />
            Back
          </button>
          <button onClick={() => sendAction("show-answer")}>
            {gameState.answerVisible ? <EyeOff size={18} /> : <Eye size={18} />}
            Show Answer
          </button>
          <button className="yellow-action" onClick={() => sendAction("mark-used", { cardId: card.id })}>
            <Check size={18} />
            Finish Card
          </button>
        </div>
      ) : null}
    </section>
  );
}

function ScoreStrip({ gameState, isAdmin = false, currentPlayerId = "" }) {
  return (
    <footer className="score-strip">
      {gameState.players.length ? (
        gameState.players.map((player) => (
          <div key={player.id} className={`score-pill ${player.id === currentPlayerId ? "current" : ""}`}>
            <span>{player.name}</span>
            <strong>{player.score}</strong>
            {isAdmin ? (
              <span className="score-tools">
                <button aria-label={`Subtract 100 from ${player.name}`} onClick={() => sendAction("adjust-score", { playerId: player.id, amount: -100 })}>
                  -100
                </button>
                <button aria-label={`Add 100 to ${player.name}`} onClick={() => sendAction("adjust-score", { playerId: player.id, amount: 100 })}>
                  +100
                </button>
              </span>
            ) : null}
          </div>
        ))
      ) : (
        <div className="score-empty">Waiting for players</div>
      )}
    </footer>
  );
}

function AdminPanel({ gameState, activeCard }) {
  const buzzedPlayer = gameState.players.find((player) => player.id === gameState.buzzedPlayerId);
  const awardAmount = activeCard?.points ?? 0;

  function markCorrect() {
    sendAction("award-buzzed");
  }

  function markWrong() {
    sendAction("penalize-buzzed");
  }

  function resetGame() {
    if (window.confirm("Reset the board and scores for the current players?")) {
      sendAction("reset-game");
    }
  }

  function clearRoom() {
    if (window.confirm("Remove every player and start a fresh room?")) {
      sendAction("clear-room");
    }
  }

  return (
    <aside className="admin-panel">
      <div className="admin-panel-main">
        <div className="buzz-status">
          <Monitor size={18} />
          <span>{buzzedPlayer ? `${buzzedPlayer.name} buzzed first` : "No active buzz"}</span>
        </div>
        <div className="roster">
          <strong>Players</strong>
          {gameState.players.length ? (
            <div className="roster-list">
              {gameState.players.map((player) => (
                <span key={player.id} className="roster-player">
                  {player.name}
                  <b>{player.score}</b>
                </span>
              ))}
            </div>
          ) : (
            <span className="roster-empty">No players joined yet</span>
          )}
        </div>
      </div>
      <div className="admin-actions">
        <button className="yellow-action" disabled={!buzzedPlayer || !activeCard} onClick={markCorrect}>
          <Gift size={18} />
          Award {awardAmount || ""} {buzzedPlayer ? `to ${buzzedPlayer.name}` : ""}
        </button>
        <button disabled={!buzzedPlayer || !activeCard} onClick={markWrong}>
          <X size={18} />
          Wrong -{awardAmount || ""}
        </button>
        <button disabled={!activeCard} onClick={() => sendAction("reopen-current-card")}>Let Others Guess</button>
        <button onClick={() => sendAction("clear-buzz")}>Clear Buzz</button>
        <button onClick={resetGame}>
          <RotateCcw size={18} />
          Reset Board
        </button>
        <button onClick={clearRoom}>
          <X size={18} />
          Clear Players
        </button>
      </div>
    </aside>
  );
}

createRoot(document.getElementById("root")).render(<App />);
