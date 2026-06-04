# Pre-shipping servers.dat with the client

This is the approach CurseForge, ATLauncher, and Technic use for
server-specific clients: the `servers.dat` file is pre-generated once on the
server, hosted as a static file, and downloaded by every player's launcher as
part of the normal modpack file-validation pass.

**Why this beats writing `servers.dat` from the launcher at launch time:**

| | Generate at launch (old) | Ship pre-built (new) |
|---|---|---|
| NBT writer runs on player's PC | yes — can have bugs | no — built once on your machine |
| File integrity checked | no | yes — MD5 via helios-core |
| Player deletes entry in-game | gone forever until reinstall | restored on next fullRepair |
| Change server address | rebuild launcher | rebuild file + bump version |
| Failure modes | many (NBT format, paths, races) | one (file unreachable) |

---

## One-time setup (~5 minutes)

### 1. Generate `servers.dat`

```bash
cd C:\gummercraft_launcher\gummercraft_launcher
node tools/make-servers-dat.js "GummerCraft" "149.202.83.15:25565"
```

This writes `servers.dat` to the current directory and prints the
`distribution.json` snippet you'll need.

**Multiple servers in one file?** Pass comma-separated lists:

```bash
node tools/make-servers-dat.js "Main,Minigames" "play.gc.fun:25565,mg.gc.fun:25566"
```

### 2. Upload `servers.dat` to the update server

Put it somewhere reachable, for example:
`http://149.202.83.15:8089/files/servers.dat`

You can use whatever path you like — just make sure the `url` field in step 3
matches.

### 3. Add the module to `distribution.json`

For each server entry, add this to its `modules` array (use exactly what
`make-servers-dat.js` printed — it includes the size and MD5):

```json
{
  "id": "gummercraft.client:servers-dat:1",
  "name": "Server List",
  "type": "File",
  "artifact": {
    "size": 84,
    "MD5": "b0e4a95ea9b397ab41d0ea80319948c4",
    "url": "http://149.202.83.15:8089/files/servers.dat",
    "path": "servers.dat"
  }
}
```

The `path: "servers.dat"` is relative to the instance directory, so the file
lands exactly where Minecraft expects: `{instanceDir}/{serverId}/servers.dat`.

That's it. Players will get the entry in their Multiplayer list the next time
they click Play.

---

## Changing the server address later

1. Run `make-servers-dat.js` again with the new address.
2. Upload the new file to the same URL.
3. In `distribution.json`, bump the trailing version segment of `id` from
   `:1` to `:2` (so launchers see it as a new module and re-fetch),
   and replace the `size` + `MD5` with what the tool printed.

Players' next launch will validate, see the MD5 mismatch, and re-download.

---

## Tips

- **Don't gzip the file.** Unlike `level.dat`, `servers.dat` is plain
  (uncompressed) NBT. The generator already writes it correctly.
- **`acceptTextures: 1`** is set on every entry by default — this silences
  the "accept server textures?" prompt some 1.16+ servers send. Edit the
  generator if you'd rather players be asked.
- **First-time players** download `servers.dat` as part of their initial
  install, so it's there before Minecraft launches.
- **Returning players** validate it on every launch via `fullRepair` —
  same flow that already keeps mods in sync.

---

## What the launcher still does on its own

Even with the pre-built `servers.dat` shipping mechanism in place, the
launcher additionally:

1. Passes `--quickPlayMultiplayer host:port` (Minecraft 1.20+) or
   `--server host --port port` (older versions) so players jump straight
   into the game without ever opening the Multiplayer menu.
2. Writes `lastServer:host:port` to `options.txt`, so if autoconnect fails
   the server is highlighted by default.

The pre-built `servers.dat` is the third (and most reliable) layer — it
guarantees the server entry exists regardless of what else happens.
