(function attachPetRenderer(globalObj) {
  const BRAND_SLOTS = {
    claude: 0,
    codex: 1,
    antigravity: 2,
  };

  function createSpriteAnimator(canvas, initialConfig) {
    const ctx = canvas.getContext("2d");
    let config = initialConfig || null;
    let state = "idle";
    let overlay = null;
    let img = null;
    let loadedUrl = "";
    let imgReady = false;
    let ovImg = null;
    let loadedOvUrl = "";
    let ovReady = false;
    let frameIndex = 0;
    let lastFrameTime = performance.now();
    let rafId = null;

    function getStateSpec() {
      if (!config || !config.states) {
        return { row: 0, frames: 1, fps: 6 };
      }
      return config.states[state] || config.states.idle || { row: 0, frames: 1, fps: 6 };
    }

    function ensureImage() {
      if (!config || !config.imageUrl) return;
      if (loadedUrl === config.imageUrl && img) return;
      loadedUrl = config.imageUrl;
      imgReady = false;
      const nextImg = new Image();
      nextImg.onload = () => {
        if (loadedUrl === config.imageUrl) {
          img = nextImg;
          imgReady = true;
          drawFrame();
        }
      };
      nextImg.onerror = () => {
        imgReady = false;
      };
      nextImg.src = config.imageUrl;
    }

    function ensureOverlayImage() {
      if (!overlay || !overlay.url) return;
      if (loadedOvUrl === overlay.url && ovImg) return;
      loadedOvUrl = overlay.url;
      ovReady = false;
      const nextImg = new Image();
      nextImg.onload = () => {
        if (loadedOvUrl === overlay.url) {
          ovImg = nextImg;
          ovReady = true;
          drawFrame();
        }
      };
      nextImg.onerror = () => {
        ovReady = false;
      };
      nextImg.src = overlay.url;
    }

    function drawFrame() {
      if (!ctx) return;
      const cw = canvas.width;
      const ch = canvas.height;
      ctx.clearRect(0, 0, cw, ch);

      if (!imgReady || !img || !config) return;

      const cols = Math.max(1, Number(config.cols) || 1);
      const rows = Math.max(1, Number(config.rows) || 1);
      const spec = getStateSpec();
      const row = Math.max(0, Math.min(rows - 1, Number(spec.row) || 0));
      const frames = Math.max(1, Math.min(cols, Number(spec.frames) || 1));
      const col = frameIndex % frames;

      const sw = img.naturalWidth / cols;
      const sh = img.naturalHeight / rows;
      if (sw <= 0 || sh <= 0) return;

      const sx = col * sw;
      const sy = row * sh;

      const scale = Math.min(cw / sw, ch / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      const dx = Math.round((cw - dw) / 2);
      const dy = Math.round(ch - dh);

      ctx.imageSmoothingEnabled = config.pixelArt === false;
      ctx.drawImage(img, sx, sy, sw, sh, dx, dy, Math.round(dw), Math.round(dh));

      // Model overlay badge in the same pixel space on the small corner when working
      if (overlay && overlay.visible && overlay.brand && ovReady && ovImg) {
        const slot = BRAND_SLOTS[overlay.brand];
        if (typeof slot === "number") {
          const tileSize = ovImg.naturalHeight || 12;
          const oxSrc = slot * tileSize;
          if (oxSrc + tileSize <= ovImg.naturalWidth) {
            const pixelScale = Math.max(1, Math.round(cw / 32));
            const destSize = tileSize * pixelScale;
            const ox = cw - destSize;
            const oy = ch - destSize;
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(ovImg, oxSrc, 0, tileSize, tileSize, ox, oy, destSize, destSize);
          }
        }
      }
    }

    function tick(now) {
      const spec = getStateSpec();
      const fps = Math.max(1, Math.min(30, Number(spec.fps) || 6));
      const frames = Math.max(1, Number(spec.frames) || 1);
      const interval = 1000 / fps;

      if (now - lastFrameTime >= interval) {
        const steps = Math.max(1, Math.floor((now - lastFrameTime) / interval));
        frameIndex = (frameIndex + steps) % frames;
        lastFrameTime = now - ((now - lastFrameTime) % interval);
        drawFrame();
      }
      rafId = requestAnimationFrame(tick);
    }

    function start() {
      if (rafId !== null) return;
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }

    function stop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function update(nextConfig, nextState, nextOverlay) {
      const stateChanged = nextState && nextState !== state;
      if (nextState) state = nextState;
      if (nextOverlay !== undefined) {
        overlay = nextOverlay;
        ensureOverlayImage();
      }
      if (nextConfig) {
        config = nextConfig;
        ensureImage();
      }
      if (stateChanged) {
        frameIndex = 0;
        lastFrameTime = performance.now();
      }
      drawFrame();
    }

    ensureImage();
    start();

    return {
      update,
      drawFrame,
      stop,
    };
  }

  globalObj.T3PetRenderer = {
    createSpriteAnimator,
  };
})(window);
