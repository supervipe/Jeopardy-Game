# Gayme Show

A Docker-friendly Jeopardy-style game for one admin screen and 2-6 player devices.

## Run with Docker Compose

```bash
docker compose up --build
```

Open these on devices connected to the same network:

- Admin: `http://YOUR_MACHINE_IP:3000/admin`
- Players: `http://YOUR_MACHINE_IP:3000/player`
- Display/home: `http://YOUR_MACHINE_IP:3000`

## Edit Questions

The question content lives at:

```text
data/game-content.json
```

It contains both rounds, five categories per round, and five clues per category.

## Add Your Logo

Put your logo image at:

```text
public/logo.png
```

With Docker, restart the container after replacing the file. You do not need to rebuild just to swap the logo because `./public` is mounted into the container. If that file is missing, the app falls back to the `GS` mark.

## Saved Game State

The live game is saved at:

```text
state/game-state.json
```

That lets the admin screen resume the same board, scores, and active clue if the server restarts.

## Debug Sync Issues

The server writes an event log here:

```text
state/events.log
```

You can also open this in the browser:

```text
http://YOUR_MACHINE_IP:3000/api/debug
```

If the admin page refreshes or players disappear, send the latest contents of `state/events.log` or the `/api/debug` output.
