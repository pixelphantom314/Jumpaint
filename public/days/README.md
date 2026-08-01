# days/ — baked, game-ready levels

Each `days/<day>/` folder is produced **offline** by `scripts/build_islands.py`
from the raw per-stroke `manifest.json`, and is the only day data the game loads
at runtime. Nothing here is committed by hand.

```
days/<day>/
  islands.json     # binned islands + gameplay masks (see README "islands.json contract")
  island_00.png    # composited transparent texture for island 0 (earliest paint)
  island_01.png    # ...
  final.png        # the finished canvas (intro screen + ending)
```

Bake a day:

```bash
python scripts/build_islands.py --day 500
```
