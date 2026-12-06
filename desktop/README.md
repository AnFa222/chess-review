# Chess Review

A desktop game-review app in the style of Chess.com's Game Review, built with Electron, Node.js and Stockfish.

## Run

```powershell
npm install
```
```powershell
npm start
```

To build a single Windows executable into `dist/`, run `npm run dist`. `npm run installer` builds a per-user installer instead, which opens much faster once installed. The packager fails if the project folder path is very long, so build from a short path.

Other commands: `npm test`, and `npm run review -- test/opera.pgn 14` for a review in the terminal.

## How Chess.com does it, and what this app does

| Chess.com Game Review | Here |
|---|---|
| Engine evaluation converted to "expected points" (0–1) that depend on rating | Logistic curve, flattened for lower ratings. **Chess.com does not publish its curve, so this is an approximation.** |
| Best 0, Excellent ≤0.02, Good ≤0.05, Inaccuracy ≤0.10, Mistake ≤0.20, Blunder >0.20 points lost | Same published cut-offs |
| Nothing documented about giving material away in decided games | This app's own addition: such a move is at least a mistake (blunder for a rook or more, or for walking into a quick mate) when the engine score confirms it. Mild labels in lost positions say so, and say if the piece can be taken |
| Brilliant: a good piece sacrifice, not bad afterwards, not completely winning anyway | Sacrifice found by exchange analysis on the board. The piece must be newly offered (not one already hanging), not a king move or a reply to check. Not given when the player already had 90% winning chances, or the best other move kept 3 pawns or a mate |
| Great: critical move, such as the only good one | Engine's first choice, where the second choice loses ≥0.15 points (0.12 under 1200) |
| Miss: failing to punish the opponent's error | Opponent just lost ≥0.10, you give it back |
| Book | About 3,900 named openings and variations from [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings). Not the same book as Chess.com's |
| Accuracy (CAPS2, proprietary) | This app's own formula, fitted to Chess.com's reported accuracy (see below) |
| Game rating | The player's entered rating, shifted by up to 500 according to how the game's accuracy compares with the usual accuracy at that rating. Needs a rating. Treat it as a guess. |
| Coach text | Rule-based: forks, pins, skewers, hanging pieces, discovered attacks, mate threats, development, files, passed pawns, material along the engine line |

Accuracy was fitted on 280 reviewed blitz and rapid games from Chess.com's public API (560 player scores), analysed at depth 14. On games held out from the fit, the average gap to Chess.com was 2.4 points (before: 4.5), and 89% were within 5 points. Other depths and time controls were not checked. Accuracy alone says little about rating: in the reference games the median was about 70 at rating 600 and 76 at 1500. Move labels and +/- scores were not part of the fit.

Sources: [move classification](https://support.chess.com/en/articles/8572705-how-are-moves-classified-what-is-a-blunder-or-brilliant-and-etc), [Game Review](https://www.chess.com/terms/game-review).

## Importing

- PGN (one or many games, comments, variations, custom start position)
- Plain move lists in SAN (`1. e4 e5 ...`) or UCI (`e2e4 e7e5`, `position startpos moves ...`)
- FEN (including partial FEN) and EPD, one per line
- Text diagrams (8 rows of piece letters or symbols, `.` for empty)
- Lichess game links, and recent games by Chess.com or Lichess username
- Drag and drop a file, or use **Set up board**

Not supported: images or photos of boards, ChessBase binary files, and variants such as Chess960.

## Animation

Pieces slide between positions, and captured pieces fade out.

## Playing from a position

**Play from here** continues from whatever is on the board: a point in a game, a point along an engine line, or a position made with **Set up board**. Play against the computer (five levels, not calibrated to ratings) or move both sides. Each of your moves is judged as you go, with take back, hints, and a full review of what you played.

## Openings

The source tables are in `data/openings/`. After changing them, run `npm run openings` to rebuild `src/core/openings-data.json`.

## Engine

The bundled engine is the full-network WebAssembly build of Stockfish 19. A review runs several copies in parallel, one per position (about half a gigabyte of memory each, released afterwards). The number is chosen for each review: at most one per two logical processors, no more than the free memory allows with 2 GB to spare, and fewer for short games. **Engine…** lets you pick a native Stockfish executable, which is stronger and faster. Cancel that file picker to go back to the bundled one.

## Layout

```
src/core/      engine driver, scoring, classification, explanations, importers (no Electron)
src/main/      Electron main process and preload bridge
src/renderer/  user interface
```

## Licences

Stockfish is GPL-3.0, so a distributed build of this app must be too. The piece graphics come from `cm-chessboard` (Wikimedia set, CC BY-SA 3.0). The opening tables are public domain (CC0, see `data/openings/COPYING.txt`).
