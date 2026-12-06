(() => {
  "use strict";

  // DOM references
  const worldCanvas = document.getElementById("world-canvas");
  const wCtx = worldCanvas.getContext("2d");
  const iconCanvas = document.getElementById("mc-clock-icon");
  const iCtx = iconCanvas.getContext("2d");

  const hoursEl = document.getElementById("hours");
  const minutesEl = document.getElementById("minutes");
  const secondsEl = document.getElementById("seconds");
  const colon1El = document.getElementById("colon-1");
  const colon2El = document.getElementById("colon-2");
  const ampmEl = document.getElementById("ampm");
  const dateLineEl = document.getElementById("date-line");
  const mcTicksEl = document.getElementById("mc-ticks");
  const mcBiomeEl = document.getElementById("mc-biome");
  const timezoneEl = document.getElementById("timezone-label");
  const phaseBadgeEl = document.getElementById("phase-badge");
  const xpLevelEl = document.getElementById("xp-level");
  const xpBarFillEl = document.getElementById("xp-bar-fill");

  const skyButtons = Array.from(document.querySelectorAll("[data-sky]"));
  const toggleFormatBtn = document.getElementById("toggle-format");
  const toggleSoundBtn = document.getElementById("toggle-sound");

  // State
  let use24Hour = true;
  let soundEnabled = false;
  let skyMode = "auto"; // auto | dawn | day | sunset | night
  let lastSecond = -1;
  let audioCtx = null;

  // Virtual pixel grid size (recomputed on resize)
  let V_W = 240;
  let V_H = 135;
  const BLOCK = 6; // 6x6 virtual pixels per Minecraft block

  // Smooth animated sky hour (0..24) so mode switches glide pleasantly
  let displayHour = getCurrentFractionalHour();

  // Deterministic pseudo-random helper for stable pixel textures
  function hash(x, y) {
    let n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function lerpColor(c1, c2, t) {
    const k = clamp(t, 0, 1);
    const r = Math.round(lerp(c1[0], c2[0], k));
    const g = Math.round(lerp(c1[1], c2[1], k));
    const b = Math.round(lerp(c1[2], c2[2], k));
    return `rgb(${r},${g},${b})`;
  }

  function shadeColor(rgb, factor) {
    const r = clamp(Math.round(rgb[0] * factor), 0, 255);
    const g = clamp(Math.round(rgb[1] * factor), 0, 255);
    const b = clamp(Math.round(rgb[2] * factor), 0, 255);
    return `rgb(${r},${g},${b})`;
  }

  function getCurrentFractionalHour() {
    const now = new Date();
    return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
  }

  function getTargetSkyHour() {
    switch (skyMode) {
      case "dawn":
        return 6.2;
      case "day":
        return 12.2;
      case "sunset":
        return 19.1;
      case "night":
        return 23.6;
      default:
        return getCurrentFractionalHour();
    }
  }

  // Shortest-path circular interpolation on 24h clock
  function approachHour(current, target, rate) {
    let diff = target - current;
    if (diff > 12) diff -= 24;
    if (diff < -12) diff += 24;
    if (Math.abs(diff) < 0.005) return target;
    let next = current + diff * rate;
    if (next < 0) next += 24;
    if (next >= 24) next -= 24;
    return next;
  }

  // Sky palette keyframes across 24 hours
  const SKY_KEYS = [
    { h: 0.0, top: [8, 12, 30], bottom: [17, 25, 56], cloud: [46, 56, 86], light: 0.34 },
    { h: 4.5, top: [12, 16, 40], bottom: [26, 32, 68], cloud: [58, 66, 98], light: 0.38 },
    { h: 6.0, top: [64, 92, 168], bottom: [244, 158, 114], cloud: [255, 210, 178], light: 0.72 },
    { h: 7.8, top: [92, 156, 248], bottom: [174, 214, 255], cloud: [246, 249, 255], light: 0.96 },
    { h: 12.5, top: [78, 146, 250], bottom: [176, 218, 255], cloud: [255, 255, 255], light: 1.0 },
    { h: 17.2, top: [90, 148, 240], bottom: [194, 215, 245], cloud: [252, 245, 236], light: 0.92 },
    { h: 19.0, top: [56, 54, 118], bottom: [238, 118, 72], cloud: [244, 166, 128], light: 0.64 },
    { h: 20.6, top: [15, 20, 48], bottom: [34, 34, 76], cloud: [62, 68, 102], light: 0.4 },
    { h: 24.0, top: [8, 12, 30], bottom: [17, 25, 56], cloud: [46, 56, 86], light: 0.34 }
  ];

  function sampleSky(hour) {
    const h = ((hour % 24) + 24) % 24;
    let a = SKY_KEYS[0];
    let b = SKY_KEYS[SKY_KEYS.length - 1];
    for (let i = 0; i < SKY_KEYS.length - 1; i++) {
      if (h >= SKY_KEYS[i].h && h <= SKY_KEYS[i + 1].h) {
        a = SKY_KEYS[i];
        b = SKY_KEYS[i + 1];
        break;
      }
    }
    const span = b.h - a.h || 1;
    const t = (h - a.h) / span;
    return {
      top: lerpColor(a.top, b.top, t),
      bottom: lerpColor(a.bottom, b.bottom, t),
      cloud: lerpColor(a.cloud, b.cloud, t),
      cloudShade: lerpColor(
        a.cloud.map((v) => Math.round(v * 0.82)),
        b.cloud.map((v) => Math.round(v * 0.82)),
        t
      ),
      light: lerp(a.light, b.light, t)
    };
  }

  function getPhaseInfo(hour) {
    if (hour >= 5 && hour < 7.5) return { code: "dawn", label: "SVÍTÁNÍ", biome: "Sunrise Plains" };
    if (hour >= 7.5 && hour < 17.8) return { code: "day", label: "DEN", biome: "Overworld Plains" };
    if (hour >= 17.8 && hour < 20.2) return { code: "sunset", label: "ZÁPAD", biome: "Sunset Valley" };
    return { code: "night", label: "NOC", biome: "Starlit Plains" };
  }

  // World entities (rebuilt when virtual width changes)
  let stars = [];
  let clouds = [];
  let smokeParticles = [];
  let fireflies = [];
  let terrainCols = [];
  let trees = [];
  let flowers = [];
  let houseCol = 0;

  function buildWorldLayout() {
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    V_H = 144;
    V_W = clamp(Math.round(V_H * aspect), 160, 320);

    worldCanvas.width = V_W;
    worldCanvas.height = V_H;
    wCtx.imageSmoothingEnabled = false;

    const cols = Math.ceil(V_W / BLOCK) + 1;
    const baseRow = Math.floor(V_H / BLOCK) - 5;

    // Terrain elevation profile in block rows (lower row number = higher elevation)
    terrainCols = [];
    for (let c = 0; c < cols; c++) {
      const wave =
        Math.sin(c * 0.24) * 1.4 +
        Math.cos(c * 0.11 + 1.2) * 1.1;
      let row = Math.round(baseRow + wave);
      terrainCols.push(row);
    }

    // Flatten a cozy plot on the right-ish side for the cottage
    houseCol = Math.max(8, Math.min(cols - 12, Math.floor(cols * 0.72)));
    const houseGround = baseRow;
    for (let c = houseCol - 1; c <= houseCol + 7; c++) {
      if (c >= 0 && c < cols) terrainCols[c] = houseGround;
    }

    // Carve a small water pond on the left-center
    const pondStart = Math.max(3, Math.floor(cols * 0.22));
    const pondEnd = pondStart + 4;
    for (let c = pondStart; c <= pondEnd; c++) {
      if (c < houseCol - 3 && c < cols) {
        terrainCols[c] = baseRow + 2;
      }
    }

    // Place blocky Minecraft trees (avoid house & pond)
    trees = [];
    const candidateCols = [
      Math.floor(cols * 0.08),
      Math.floor(cols * 0.16),
      Math.floor(cols * 0.44),
      Math.floor(cols * 0.56),
      Math.floor(cols * 0.91)
    ];
    candidateCols.forEach((c, idx) => {
      if (
        c > 1 &&
        c < cols - 2 &&
        (c < houseCol - 2 || c > houseCol + 8) &&
        (c < pondStart - 1 || c > pondEnd + 1)
      ) {
        trees.push({
          col: c,
          height: idx % 2 === 0 ? 4 : 3,
          birch: idx % 3 === 1
        });
      }
    });

    // Scatter flowers
    flowers = [];
    for (let c = 1; c < cols - 1; c++) {
      const nearHouse = c >= houseCol - 1 && c <= houseCol + 7;
      const inPond = c >= pondStart && c <= pondEnd;
      const hasTree = trees.some((t) => Math.abs(t.col - c) <= 1);
      if (!nearHouse && !inPond && !hasTree && hash(c, 9.3) > 0.74) {
        flowers.push({
          col: c,
          type: hash(c, 21.7) > 0.45 ? "poppy" : "dandelion"
        });
      }
    }

    // Stars
    stars = [];
    const starCount = Math.floor(V_W * 0.32);
    for (let i = 0; i < starCount; i++) {
      stars.push({
        x: Math.floor(hash(i, 1.1) * V_W),
        y: Math.floor(hash(i, 2.3) * (V_H * 0.58)),
        size: hash(i, 3.7) > 0.82 ? 2 : 1,
        phase: hash(i, 4.9) * Math.PI * 2
      });
    }

    // Clouds
    clouds = [];
    const cloudCount = Math.max(5, Math.floor(V_W / 46));
    for (let i = 0; i < cloudCount; i++) {
      clouds.push({
        x: hash(i, 7.1) * (V_W + 60) - 30,
        y: 12 + Math.floor(hash(i, 8.2) * 34),
        w: 22 + Math.floor(hash(i, 9.4) * 26),
        h: 5 + Math.floor(hash(i, 10.6) * 4),
        speed: 2.2 + hash(i, 11.8) * 2.8
      });
    }

    // Fireflies
    fireflies = [];
    for (let i = 0; i < 14; i++) {
      fireflies.push({
        x: hash(i, 31.1) * V_W,
        y: V_H * 0.62 + hash(i, 32.4) * (V_H * 0.26),
        phase: hash(i, 33.7) * Math.PI * 2,
        speed: 0.7 + hash(i, 34.9) * 0.8
      });
    }
  }

  // Draw a textured Minecraft block at grid (col, row)
  function drawBlock(col, row, type, light) {
    const x = col * BLOCK;
    const y = row * BLOCK;

    if (type === "grass") {
      // Dirt base
      wCtx.fillStyle = shadeColor([124, 86, 56], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      // Grass top strip + jagged overhang
      wCtx.fillStyle = shadeColor([93, 158, 52], light);
      wCtx.fillRect(x, y, BLOCK, 2);
      wCtx.fillStyle = shadeColor([74, 134, 41], light);
      wCtx.fillRect(x + 1, y + 2, 2, 1);
      wCtx.fillRect(x + 4, y + 2, 2, 1);
      // Dirt pixel speckles
      wCtx.fillStyle = shadeColor([96, 65, 42], light);
      wCtx.fillRect(x + 1, y + 4, 1, 1);
      wCtx.fillRect(x + 4, y + 3, 1, 1);
      wCtx.fillStyle = shadeColor([144, 104, 70], light);
      wCtx.fillRect(x + 3, y + 5, 1, 1);
    } else if (type === "dirt") {
      wCtx.fillStyle = shadeColor([120, 82, 53], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([92, 62, 40], light);
      if (hash(col, row) > 0.35) wCtx.fillRect(x + 1, y + 1, 2, 1);
      wCtx.fillRect(x + 4, y + 4, 1, 2);
      wCtx.fillStyle = shadeColor([142, 101, 68], light);
      wCtx.fillRect(x + 2, y + 3, 1, 1);
    } else if (type === "stone") {
      wCtx.fillStyle = shadeColor([118, 120, 126], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([92, 95, 102], light);
      wCtx.fillRect(x, y + 2, 3, 1);
      wCtx.fillRect(x + 3, y + 4, 3, 1);
      wCtx.fillStyle = shadeColor([144, 146, 152], light);
      wCtx.fillRect(x + 1, y + 1, 2, 1);
    } else if (type === "plank") {
      wCtx.fillStyle = shadeColor([168, 130, 80], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([124, 92, 52], light);
      wCtx.fillRect(x, y + 2, BLOCK, 1);
      wCtx.fillRect(x, y + 5, BLOCK, 1);
      wCtx.fillRect(x + 3, y, 1, 2);
      wCtx.fillRect(x + 1, y + 3, 1, 2);
    } else if (type === "log") {
      wCtx.fillStyle = shadeColor([104, 76, 46], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([76, 54, 32], light);
      wCtx.fillRect(x + 1, y, 1, BLOCK);
      wCtx.fillRect(x + 4, y, 1, BLOCK);
    } else if (type === "birch") {
      wCtx.fillStyle = shadeColor([224, 222, 214], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([56, 56, 58], light);
      wCtx.fillRect(x + 1, y + 1, 2, 1);
      wCtx.fillRect(x + 3, y + 4, 2, 1);
    } else if (type === "leaves") {
      wCtx.fillStyle = shadeColor([56, 128, 38], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([78, 156, 48], light);
      wCtx.fillRect(x + 1, y + 1, 2, 2);
      wCtx.fillRect(x + 4, y + 3, 2, 2);
      wCtx.fillStyle = shadeColor([38, 92, 26], light);
      wCtx.fillRect(x, y + 4, 2, 2);
      wCtx.fillRect(x + 3, y, 2, 1);
    } else if (type === "cobble") {
      wCtx.fillStyle = shadeColor([110, 112, 116], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([74, 76, 80], light);
      wCtx.fillRect(x, y + 2, BLOCK, 1);
      wCtx.fillRect(x + 2, y, 1, 3);
      wCtx.fillRect(x + 4, y + 3, 1, 3);
      wCtx.fillStyle = shadeColor([142, 144, 148], light);
      wCtx.fillRect(x + 1, y + 4, 2, 1);
    } else if (type === "roof") {
      wCtx.fillStyle = shadeColor([124, 62, 42], light);
      wCtx.fillRect(x, y, BLOCK, BLOCK);
      wCtx.fillStyle = shadeColor([154, 82, 56], light);
      wCtx.fillRect(x, y, BLOCK, 2);
      wCtx.fillStyle = shadeColor([88, 42, 28], light);
      wCtx.fillRect(x, y + 5, BLOCK, 1);
    }
  }

  function drawWorld(timeSec, dt) {
    displayHour = approachHour(displayHour, getTargetSkyHour(), clamp(dt * 3.5, 0.02, 0.25));
    const sky = sampleSky(displayHour);

    // 1. Sky gradient
    const skyGrad = wCtx.createLinearGradient(0, 0, 0, V_H * 0.8);
    skyGrad.addColorStop(0, sky.top);
    skyGrad.addColorStop(1, sky.bottom);
    wCtx.fillStyle = skyGrad;
    wCtx.fillRect(0, 0, V_W, V_H);

    // 2. Twinkling pixel stars (visible when light < 0.65)
    const starAlpha = clamp((0.68 - sky.light) / 0.34, 0, 1);
    if (starAlpha > 0.02) {
      for (const s of stars) {
        const twinkle = 0.55 + 0.45 * Math.sin(timeSec * 2.1 + s.phase);
        wCtx.fillStyle = `rgba(240, 246, 255, ${(starAlpha * twinkle).toFixed(2)})`;
        wCtx.fillRect(s.x, s.y, s.size, s.size);
      }
    }

    // 3. Square Minecraft Sun & Moon orbiting across the sky
    // Sun rises at 6:00 (left), peaks at 12:00 (top), sets at 18:00 (right)
    const sunAngle = ((displayHour - 6) / 24) * Math.PI * 2;
    const orbitCx = V_W * 0.5;
    const orbitCy = V_H * 0.72;
    const orbitRx = V_W * 0.42;
    const orbitRy = V_H * 0.58;

    const sunX = Math.round(orbitCx - Math.cos(sunAngle) * orbitRx);
    const sunY = Math.round(orbitCy - Math.sin(sunAngle) * orbitRy);
    if (sunY < V_H * 0.82) {
      // Outer warm pixel halo
      wCtx.fillStyle = "rgba(255, 232, 130, 0.22)";
      wCtx.fillRect(sunX - 10, sunY - 10, 20, 20);
      wCtx.fillStyle = "#ffe066";
      wCtx.fillRect(sunX - 7, sunY - 7, 14, 14);
      wCtx.fillStyle = "#fff9c4";
      wCtx.fillRect(sunX - 5, sunY - 5, 10, 10);
    }

    const moonX = Math.round(orbitCx + Math.cos(sunAngle) * orbitRx);
    const moonY = Math.round(orbitCy + Math.sin(sunAngle) * orbitRy);
    if (moonY < V_H * 0.82) {
      wCtx.fillStyle = "rgba(186, 214, 255, 0.18)";
      wCtx.fillRect(moonX - 9, moonY - 9, 18, 18);
      wCtx.fillStyle = "#dce8ff";
      wCtx.fillRect(moonX - 6, moonY - 6, 12, 12);
      wCtx.fillStyle = "#9eb3d6";
      wCtx.fillRect(moonX - 4, moonY - 3, 3, 2);
      wCtx.fillRect(moonX + 1, moonY + 1, 3, 3);
      wCtx.fillRect(moonX - 2, moonY + 3, 2, 2);
    }

    // 4. Blocky drifting Minecraft clouds
    for (const cl of clouds) {
      cl.x += cl.speed * dt;
      if (cl.x > V_W + 24) cl.x = -cl.w - 12;
      const cx = Math.round(cl.x);
      wCtx.fillStyle = sky.cloudShade;
      wCtx.fillRect(cx, cl.y + 2, cl.w, cl.h);
      wCtx.fillStyle = sky.cloud;
      wCtx.fillRect(cx, cl.y, cl.w, cl.h - 1);
    }

    // 5. Distant voxel mountains (stepped blocky silhouettes)
    const mCols = Math.ceil(V_W / 4);
    for (let i = 0; i < mCols; i++) {
      const mx = i * 4;
      const peak =
        Math.sin(i * 0.09 + 0.6) * 14 +
        Math.cos(i * 0.21) * 7 +
        Math.sin(i * 0.04) * 9;
      const my = Math.round(V_H * 0.58 - peak);
      wCtx.fillStyle = shadeColor([78, 92, 120], sky.light * 0.92 + 0.08);
      wCtx.fillRect(mx, my, 4, V_H - my);
      // Snow cap on highest peaks
      if (my < V_H * 0.44) {
        wCtx.fillStyle = shadeColor([228, 238, 248], sky.light * 0.88 + 0.12);
        wCtx.fillRect(mx, my, 4, 4);
      }
    }

    // 6. Foreground voxel terrain, water pond, trees, flowers, cottage
    const totalRows = Math.ceil(V_H / BLOCK) + 1;
    const waterLevelRow = Math.floor(V_H / BLOCK) - 4;

    for (let c = 0; c < terrainCols.length; c++) {
      const topRow = terrainCols[c];
      // Fill water if terrain dips below waterLevelRow
      if (topRow > waterLevelRow) {
        for (let r = waterLevelRow; r < topRow; r++) {
          const shimmer = Math.sin(timeSec * 2.5 + c * 0.9) * 10;
          wCtx.fillStyle = shadeColor([48 + shimmer, 122 + shimmer, 214], sky.light * 0.9 + 0.15);
          wCtx.fillRect(c * BLOCK, r * BLOCK, BLOCK, BLOCK);
          if (r === waterLevelRow) {
            wCtx.fillStyle = "rgba(255,255,255,0.22)";
            wCtx.fillRect(c * BLOCK + ((c + Math.floor(timeSec * 2)) % 3), r * BLOCK + 1, 2, 1);
          }
        }
      }

      for (let r = topRow; r < totalRows; r++) {
        if (r === topRow) {
          drawBlock(c, r, topRow > waterLevelRow ? "dirt" : "grass", sky.light);
        } else if (r < topRow + 2) {
          drawBlock(c, r, "dirt", sky.light);
        } else {
          drawBlock(c, r, "stone", sky.light);
        }
      }
    }

    // Trees
    for (const tr of trees) {
      const groundRow = terrainCols[tr.col];
      const trunkType = tr.birch ? "birch" : "log";
      for (let h = 1; h <= tr.height; h++) {
        drawBlock(tr.col, groundRow - h, trunkType, sky.light);
      }
      const canopyTop = groundRow - tr.height - 1;
      for (let dy = -1; dy <= 1; dy++) {
        const span = dy === -1 ? 1 : 2;
        for (let dx = -span; dx <= span; dx++) {
          if (dy === 1 && Math.abs(dx) === 2 && hash(tr.col + dx, dy) > 0.5) continue;
          drawBlock(tr.col + dx, canopyTop + dy, "leaves", sky.light);
        }
      }
    }

    // Flowers
    for (const fl of flowers) {
      const groundRow = terrainCols[fl.col];
      const fx = fl.col * BLOCK + 2;
      const fy = groundRow * BLOCK;
      wCtx.fillStyle = shadeColor([62, 140, 42], sky.light);
      wCtx.fillRect(fx, fy - 3, 1, 3);
      wCtx.fillStyle =
        fl.type === "poppy"
          ? shadeColor([228, 52, 44], sky.light * 0.85 + 0.18)
          : shadeColor([248, 214, 48], sky.light * 0.85 + 0.18);
      wCtx.fillRect(fx - 1, fy - 5, 3, 2);
    }

    // Cozy Minecraft Cottage
    const hRow = terrainCols[houseCol];
    const isWarmGlow = sky.light < 0.72;
    const flicker = 0.88 + 0.12 * Math.sin(timeSec * 9.5);

    // Chimney
    drawBlock(houseCol + 5, hRow - 5, "cobble", sky.light);
    drawBlock(houseCol + 5, hRow - 6, "cobble", sky.light);

    // Walls (5 blocks wide x 3 blocks tall)
    for (let dx = 0; dx <= 5; dx++) {
      for (let dy = 1; dy <= 3; dy++) {
        const isCorner = dx === 0 || dx === 5;
        const type = dy === 1 ? "cobble" : isCorner ? "log" : "plank";
        drawBlock(houseCol + dx, hRow - dy, type, sky.light);
      }
    }

    // Stepped roof
    for (let dx = -1; dx <= 6; dx++) {
      drawBlock(houseCol + dx, hRow - 4, "roof", sky.light);
    }
    for (let dx = 0; dx <= 5; dx++) {
      drawBlock(houseCol + dx, hRow - 5, "roof", sky.light);
    }
    for (let dx = 1; dx <= 4; dx++) {
      drawBlock(houseCol + dx, hRow - 6, "roof", sky.light);
    }

    // Wooden door
    const doorX = (houseCol + 1) * BLOCK + 1;
    const doorY = (hRow - 2) * BLOCK + 1;
    wCtx.fillStyle = shadeColor([98, 66, 36], sky.light);
    wCtx.fillRect(doorX, doorY, BLOCK - 1, BLOCK * 2 - 1);
    wCtx.fillStyle = shadeColor([66, 44, 24], sky.light);
    wCtx.fillRect(doorX + 1, doorY + 1, BLOCK - 3, 3);
    wCtx.fillStyle = "#e2c060";
    wCtx.fillRect(doorX + BLOCK - 3, doorY + 6, 1, 1);

    // Glowing window (2 blocks wide)
    const winX = (houseCol + 3) * BLOCK + 1;
    const winY = (hRow - 2) * BLOCK + 1;
    if (isWarmGlow) {
      wCtx.fillStyle = `rgba(255, 194, 72, ${(0.22 * flicker).toFixed(2)})`;
      wCtx.fillRect(winX - 3, winY - 3, BLOCK * 2 + 4, BLOCK + 4);
      wCtx.fillStyle = `rgb(${Math.round(255 * flicker)}, ${Math.round(205 * flicker)}, 92)`;
    } else {
      wCtx.fillStyle = "#93c5fd";
    }
    wCtx.fillRect(winX, winY, BLOCK * 2 - 2, BLOCK - 1);
    // Window crossbars
    wCtx.fillStyle = shadeColor([72, 48, 28], sky.light);
    wCtx.fillRect(winX + BLOCK - 2, winY, 1, BLOCK - 1);

    // Outdoor Minecraft torch next to the cottage
    const torchX = (houseCol - 1) * BLOCK + 2;
    const torchY = hRow * BLOCK;
    wCtx.fillStyle = shadeColor([122, 86, 48], sky.light);
    wCtx.fillRect(torchX, torchY - 4, 2, 4);
    wCtx.fillStyle = "#ffae24";
    wCtx.fillRect(torchX, torchY - 6, 2, 2);
    wCtx.fillStyle = "#fff3a6";
    wCtx.fillRect(torchX, torchY - 6, 1, 1);
    if (isWarmGlow) {
      wCtx.fillStyle = `rgba(255, 178, 56, ${(0.2 * flicker).toFixed(2)})`;
      wCtx.fillRect(torchX - 5, torchY - 10, 12, 12);
    }

    // Chimney smoke particles
    if (Math.random() < dt * 2.2) {
      smokeParticles.push({
        x: (houseCol + 5) * BLOCK + 2,
        y: (hRow - 6) * BLOCK - 1,
        life: 0,
        maxLife: 3.5 + Math.random() * 1.5
      });
    }
    for (let i = smokeParticles.length - 1; i >= 0; i--) {
      const p = smokeParticles[i];
      p.life += dt;
      p.y -= dt * 5.2;
      p.x += Math.sin(timeSec * 1.5 + i) * dt * 2.4;
      if (p.life >= p.maxLife) {
        smokeParticles.splice(i, 1);
        continue;
      }
      const alpha = (1 - p.life / p.maxLife) * 0.45;
      const size = p.life > 1.8 ? 3 : 2;
      wCtx.fillStyle = `rgba(220, 226, 236, ${alpha.toFixed(2)})`;
      wCtx.fillRect(Math.round(p.x), Math.round(p.y), size, size);
    }

    // Night fireflies
    if (starAlpha > 0.25) {
      for (const ff of fireflies) {
        const fx = Math.round(ff.x + Math.sin(timeSec * ff.speed + ff.phase) * 8);
        const fy = Math.round(ff.y + Math.cos(timeSec * ff.speed * 1.3 + ff.phase) * 4);
        const glow = (0.4 + 0.6 * Math.abs(Math.sin(timeSec * 2.2 + ff.phase))) * starAlpha;
        wCtx.fillStyle = `rgba(178, 255, 78, ${glow.toFixed(2)})`;
        wCtx.fillRect(fx, fy, 1, 1);
      }
    }
  }

  // Draw the classic 16x16 pixel-art Minecraft Golden Clock icon
  function drawMinecraftClockIcon(hour) {
    iCtx.clearRect(0, 0, 16, 16);
    iCtx.imageSmoothingEnabled = false;

    const isDay = hour >= 6 && hour < 18;

    // Inner dial sky (top half shows current sky, bottom shows opposite)
    iCtx.fillStyle = isDay ? "#4c8bf5" : "#151d42";
    iCtx.fillRect(3, 3, 10, 5);
    iCtx.fillStyle = isDay ? "#18224d" : "#4c8bf5";
    iCtx.fillRect(3, 8, 10, 5);

    // Sun & Moon dots rotating along dial
    const phase = ((hour - 6) / 24) * Math.PI * 2;
    const sx = Math.round(7.5 - Math.cos(phase) * 3.2);
    const sy = Math.round(7.5 - Math.sin(phase) * 3.2);
    const mx = Math.round(7.5 + Math.cos(phase) * 3.2);
    const my = Math.round(7.5 + Math.sin(phase) * 3.2);

    iCtx.fillStyle = "#ffe14d";
    iCtx.fillRect(sx, sy, 2, 2);
    iCtx.fillStyle = "#e2e8f0";
    iCtx.fillRect(mx, my, 2, 2);

    // Golden pixel frame (classic octagonal Minecraft Clock bezel)
    const goldDark = "#8a5a00";
    const goldMid = "#e5a918";
    const goldBright = "#fff07c";

    const outline = [
      [5, 1, 6, 1], [3, 2, 2, 1], [11, 2, 2, 1], [2, 3, 1, 2], [13, 3, 1, 2],
      [1, 5, 1, 6], [14, 5, 1, 6], [2, 11, 1, 2], [13, 11, 1, 2],
      [3, 13, 2, 1], [11, 13, 2, 1], [5, 14, 6, 1]
    ];
    iCtx.fillStyle = goldDark;
    outline.forEach(([x, y, w, h]) => iCtx.fillRect(x, y, w, h));

    const rim = [
      [5, 2, 6, 1], [3, 3, 2, 1], [11, 3, 2, 1], [3, 4, 1, 1], [12, 4, 1, 1],
      [2, 5, 1, 6], [13, 5, 1, 6], [3, 11, 1, 1], [12, 11, 1, 1],
      [3, 12, 2, 1], [11, 12, 2, 1], [5, 13, 6, 1]
    ];
    iCtx.fillStyle = goldMid;
    rim.forEach(([x, y, w, h]) => iCtx.fillRect(x, y, w, h));

    // Specular highlights + center pin
    iCtx.fillStyle = goldBright;
    iCtx.fillRect(5, 2, 3, 1);
    iCtx.fillRect(2, 5, 1, 3);
    iCtx.fillStyle = "#c92a2a";
    iCtx.fillRect(7, 7, 2, 2);
  }

  // Soft retro wooden block tick sound (optional, muted by default)
  function playTickSound(isEvenSecond) {
    if (!soundEnabled) return;
    try {
      if (!audioCtx) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) return;
        audioCtx = new AudioCtor();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = "square";
      osc.frequency.setValueAtTime(isEvenSecond ? 620 : 510, now);
      osc.frequency.exponentialRampToValueAtTime(180, now + 0.03);

      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
    } catch (_) {
      // Ignore audio restrictions silently
    }
  }

  const dateFormatter = new Intl.DateTimeFormat("cs-CZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });

  function detectTimezone() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return tz ? tz.replace("_", " ") : "Local";
    } catch (_) {
      return "Local";
    }
  }
  timezoneEl.textContent = detectTimezone();

  function updateClockHUD() {
    const now = new Date();
    const rawHours = now.getHours();
    const minutes = now.getMinutes();
    const seconds = now.getSeconds();

    let displayH = rawHours;
    if (!use24Hour) {
      ampmEl.hidden = false;
      ampmEl.textContent = rawHours >= 12 ? "PM" : "AM";
      displayH = rawHours % 12 || 12;
    } else {
      ampmEl.hidden = true;
    }

    hoursEl.textContent = String(displayH).padStart(2, "0");
    minutesEl.textContent = String(minutes).padStart(2, "0");
    secondsEl.textContent = String(seconds).padStart(2, "0");

    // Subtle colon blink every half-second
    const dim = now.getMilliseconds() >= 500;
    colon1El.classList.toggle("is-dim", dim);
    colon2El.classList.toggle("is-dim", dim);

    // Date & XP seconds bar
    if (seconds !== lastSecond) {
      lastSecond = seconds;
      dateLineEl.textContent = dateFormatter.format(now);
      xpLevelEl.textContent = String(seconds);
      xpBarFillEl.style.width = `${(seconds / 59) * 100}%`;
      playTickSound(seconds % 2 === 0);
    }

    // Minecraft ticks (0 = 06:00, 6000 = 12:00, 12000 = 18:00, 18000 = 00:00)
    const activeHour = skyMode === "auto" ? getCurrentFractionalHour() : displayHour;
    const mcTicks = Math.floor((((activeHour - 6 + 24) % 24) / 24) * 24000);
    mcTicksEl.textContent = `${mcTicks} / 24000`;

    const phase = getPhaseInfo(activeHour);
    phaseBadgeEl.textContent = phase.label;
    phaseBadgeEl.dataset.phase = phase.code;
    mcBiomeEl.textContent = phase.biome;

    drawMinecraftClockIcon(activeHour);
  }

  // Event listeners
  skyButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      skyMode = btn.dataset.sky;
      skyButtons.forEach((b) => b.classList.toggle("is-active", b === btn));
    });
  });

  toggleFormatBtn.addEventListener("click", () => {
    use24Hour = !use24Hour;
    toggleFormatBtn.textContent = use24Hour ? "24h" : "12h";
    updateClockHUD();
  });

  toggleSoundBtn.addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    toggleSoundBtn.textContent = soundEnabled ? "Zvuk: Zap" : "Zvuk: Vyp";
    toggleSoundBtn.setAttribute("aria-pressed", String(soundEnabled));
    if (soundEnabled) playTickSound(true);
  });

  window.addEventListener("resize", buildWorldLayout);

  // Start loop
  buildWorldLayout();
  updateClockHUD();

  let prevTs = performance.now();
  function frame(ts) {
    const dt = Math.min((ts - prevTs) / 1000, 0.1);
    prevTs = ts;
    drawWorld(ts / 1000, dt);
    updateClockHUD();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
