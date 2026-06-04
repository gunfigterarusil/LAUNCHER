# RAM System Testing Plan & Verification

## Pre-Test Setup

**System Info Required:**
- RAM: [___ GB] (get from `wmic OS get TotalVisibleMemorySize`)
- Electron: v[___] (see package.json)
- Java: [___ versions installed]

---

## TEST 1: Corruption Recovery on Load ✓

**Purpose:** Verify that pre-existing 505G corruption is fixed when Settings are opened

**Setup:**
1. Manually edit `%APPDATA%\GummerCraft\config.json`
2. Find `"javaConfig"` section, set: `"maxRAM": "505G"`
3. Save config.json

**Test:**
1. Open Settings → Java Tab
2. Observe: RAM slider should show ~11 GB (or absMax), NOT 505 GB
3. Close Settings without changing anything
4. Verify: No crashes, clean logs

**Expected:** Slider clamps to safe value, old 505G value not persisted to UI

**Log Check:**
```
logs/console.log or logs/launcher.log should show:
  - "Loading config.json"
  - No "TypeError" or crash
```

---

## TEST 2: RAM Slider Limits ✓

**Purpose:** Verify slider min/max constraints work correctly

**Setup:**
1. Open Settings → Java Tab
2. Note the current server selected

**Test A: Max Boundary**
1. Try to drag RAM slider to maximum
2. Slider.max should equal absMax (calculated from system RAM)
3. Cannot move beyond max value

**Test B: Min Boundary**
1. Try to drag RAM slider to minimum
2. Slider.min should equal absMin (usually 1-3 GB)
3. Cannot move below min value

**Expected:** Slider respects physical RAM limits (no way to set > absMax)

**Verification:**
```
Open DevTools Console and run:
document.getElementById('settingsMaxRAMRange').getAttribute('max')
// Should show: 10 (or your absMax based on system RAM)
```

---

## TEST 3: Save & Load Cycle ✓

**Purpose:** Verify RAM values persist correctly across app restart

**Setup:**
1. Open Settings → Java Tab
2. Note current server (default is usually first server)

**Test:**
1. Set RAM slider to 6 GB (pick specific value: not 2, not max)
2. Click "Save Settings" / confirm
3. Close Settings tab
4. Navigate to different server (if available)
5. Navigate back to original server
6. Open Java Tab again

**Expected:** RAM slider shows 6 GB (not default 2 GB)

**Log Verification:**
```
Look in logs/launcher.log:
  - Should see "setMaxRAM('serverId', '6G')"
  - Should see config.json save with maxRAM: "6G"
```

**Nuclear Option Verification:**
1. Close entire launcher
2. Reopen launcher
3. Open Settings → Java Tab
4. Slider should still show 6 GB ✓

---

## TEST 4: FreePlay RAM Independent ✓

**Purpose:** Verify FreePlay RAM is independent from server RAM

**Setup:**
1. Server 'main': Set to 8 GB (save)
2. FreePlay: Set to 2 GB (via FreePlay slider)

**Test:**
1. Launch server 'main'
   - Monitor Java process: `tasklist /v | findstr java`
   - Note: Should use ~8 GB (Xmx8G)
2. Close Minecraft
3. Launch FreePlay
   - Monitor Java process
   - Note: Should use ~2 GB (Xmx2G)

**Expected:** Two independent launches, each respects its own RAM setting

**Log Verification:**
```
logs/launcher.log should show:
  - Server launch: "JVM args (safe): -Xmx8G -Xms8G ..."
  - FreePlay launch: "JVM args (safe): -Xmx2G -Xms1024M ..." (Xms = 25% of Xmx)
```

---

## TEST 5: JVM Argument Construction ✓

**Purpose:** Verify RAM strings are formatted correctly for Java

**Setup:**
1. Set RAM to 4.5 GB (non-integer)
2. Save
3. Launch server (or monitor launch in logs)

**Test:**
1. Check launcher logs for Java spawn command
2. Look for `-Xmx` argument

**Expected:**
```
For 4.5 GB: -Xmx4608M (4.5 * 1024)
For 4.0 GB: -Xmx4G
For 2.5 GB: -Xmx2560M
```

**Verification in Logs:**
```
logs/launcher.log:
  search for "spawn" or "java" or "-Xmx"
  Verify format matches Java expectations
```

---

## TEST 6: Minimum RAM Floor ✓

**Purpose:** Verify 512 MB minimum is enforced

**Setup:**
1. Somehow set RAM to < 512 MB (manual config edit or slider minimum)

**Test:**
1. Open Settings Java Tab
2. Verify slider doesn't allow < 512 MB (or minimum configured)

**Expected:** Minimum floor is respected

**Verification:**
```
configmanager.js line 781: Math.max(512, ...)
means smallest allowed is 512 MB
```

---

## TEST 7: System RAM Boundary ✓

**Purpose:** On multi-system test, verify absMax calculation

**System A: 4 GB RAM**
- Expected absMax: 2 GB (4 * 0.75 / 1.5 rounding)

**System B: 8 GB RAM**  
- Expected absMax: 6 GB

**System C: 16 GB RAM**
- Expected absMax: 12 GB

**System D: 32 GB RAM**
- Expected absMax: 20 GB (16 * 0.75 + (32-16) * 0.125)

**Test:**
1. Run on each system
2. Open Settings
3. Note slider.max value
4. Verify it matches expected absMax

**Calculation Verification:**
```js
// In browser console:
ConfigManager.getAbsoluteMaxRAM()
// Should match expected value
```

---

## TEST 8: Config Migration Path ✓

**Purpose:** Verify old corrupted configs are handled safely

**Setup:**
1. Clean launcher (fresh install or new config)
2. **NOT YET LAUNCHED**: Manually add corrupted entry to config.json:
```json
{
  "javaConfig": {
    "server1": {
      "maxRAM": "505G",
      "minRAM": "512M",
      "executable": null,
      "jvmOptions": []
    }
  }
}
```

**Test:**
1. Launch launcher
2. Open Settings → Java Tab → select server1
3. Observe RAM slider value

**Expected:** Slider shows safe value (~11 GB), not 505 GB

**No Recovery Needed Test:**
1. Close Settings
2. Close launcher
3. Check config.json
4. Verify: 505G might still be in the file (not auto-corrected in config)
5. Reopen launcher → Settings → slider shows safe value again ✓

**Rationale:** We clamp on load (UI), not in config file. This avoids unnecessary writes and is safe.

---

## TEST 9: Launch Without Opening Settings ✓

**Purpose:** Verify game launches correctly even if Settings never opened

**Setup:**
1. Fresh launcher with corrupted config (505G for example)
2. **DO NOT** open Settings tab

**Test:**
1. Select a server
2. Click "Launch"
3. Game should launch successfully
4. Monitor Minecraft window / Java process

**Expected:** 
- Game launches (not crashed due to 505G)
- Java process has safe Xmx value (~8-10 GB, not 505 GB)

**Verification:**
```
Open Task Manager → Processes → java.exe
Check Memory column: should show normal value, not 505 GB
```

---

## TEST 10: Logging Security ✓

**Purpose:** Verify credentials are NOT logged

**Setup:**
1. Launch game
2. Open launcher logs

**Test:**
1. Search logs for patterns:
   - Access-token: should NOT appear
   - UUID (player ID): should NOT appear  
   - Authlib URL: should NOT appear
   - Mojang token: should NOT appear

2. Verify safe args ARE logged:
   - Should find: `-Xmx[size]`
   - Should find: `java.version`
   - Should find: server name

**Expected:**
```
logs/launcher.log contains:
  ✓ "Server: main, Java: 11.0.15, RAM: -Xmx8G"
  ✓ "JVM args (safe): -Xmx8G -Xms8G -Djava.library.path=..."
  
Logs DO NOT contain:
  ✗ any JWT token
  ✗ any long UUID
  ✗ http://authserver...
  ✗ -javaagent:...
```

---

## TEST 11: Edge Case: Slider Precision ✓

**Purpose:** Verify decimal RAM values handled correctly

**Test:**
1. Set RAM to 4.5 GB
2. Save
3. Reopen Settings → should show 4.5 GB
4. Launch game → should use -Xmx4608M

**Expected:** No rounding errors, decimal values work fine

---

## TEST 12: Multi-Server Independence ✓

**Purpose:** Verify each server has independent RAM setting

**Setup:**
1. Multiple servers available (if launcher has them)

**Test:**
1. Server A: Set RAM to 8 GB
2. Server B: Set RAM to 4 GB
3. Switch to Server A → launch
4. Check log: should see -Xmx8G
5. Switch to Server B → launch
6. Check log: should see -Xmx4G

**Expected:** Each server respects its own saved RAM value

---

## Regression Test: No Crashes on Edge Cases ✓

Run through these without crashes:

1. [ ] Open/close Settings multiple times
2. [ ] Change server selection while Settings open
3. [ ] Change RAM, click "Save", immediately close launcher
4. [ ] Manually corrupt config.json to `"maxRAM": "999999G"`
5. [ ] Delete config.json entirely (should use defaults)
6. [ ] Open Settings while game is launching
7. [ ] Set RAM to minimum, launch game

**Expected:** No crashes, logs show graceful handling

---

## Performance Test: Settings Load Speed ✓

**Purpose:** Ensure RAM clamping doesn't slow down Settings load

**Test:**
1. Time from "Open Settings" to "Java Tab visible"
2. Should be < 2 seconds (no noticeable lag)

**Expected:** initSettingsValues with clamping is negligible overhead

---

## Deployment Checklist

- [ ] RAM_SYSTEM_AUDIT.md reviewed and approved
- [ ] All 12 tests executed on at least one system
- [ ] No crashes or error logs
- [ ] Security: no credentials in logs
- [ ] Backward compatibility: old configs don't cause issues
- [ ] Version bumped (if not already: 2.7.0)
- [ ] Changelog updated

---

## Known Limitations / Design Decisions

1. **Config Not Auto-Corrected**: We clamp on load (UI/runtime), not in config.json file.
   - **Why:** Avoids unnecessary writes, simpler code, still safe
   - **Trade-off:** 505G might still exist in config.json but never reaches Java

2. **Xms = 25% of Xmx (FreePlay only)**: MinRAM for servers = MaxRAM (no scaling).
   - **Why:** Server mode needs predictable memory behavior, FreePlay more flexible
   - **Impact:** Server will use full RAM immediately vs gradual growth

3. **No Auto-Cleanup of javaConfig**: Once a server entry exists, it stays (even if server deleted).
   - **Why:** User might want to keep settings if server reappears
   - **Non-issue:** Doesn't hurt, just takes ~100 bytes per server

