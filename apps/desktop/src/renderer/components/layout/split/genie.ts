function ease(value: number) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// The top edge pinches in first. Each lower scanline follows a little later,
// with less delay vertically so the image stays continuous as it bends.
export function genieLine(pane: DOMRect, tile: DOMRect, row: number, time: number) {
  const pinch = ease((time - row * 0.44) / 0.56);
  const pull = ease((time - row * 0.26) / 0.74);
  const y = pane.top + row * pane.height;
  return {
    left: pane.left + (tile.left - pane.left) * pinch,
    width: pane.width + (tile.width - pane.width) * pinch,
    y: y + (tile.top + row * tile.height - y) * pull,
  };
}

interface Genie {
  image: HTMLImageElement;
  pane: DOMRect;
  tile: DOMRect;
  restore: boolean;
}

export function animateGenie(canvas: HTMLCanvasElement, motion: Genie, finish: () => void) {
  const { image, pane, tile, restore } = motion;
  const ctx = canvas.getContext("2d");
  if (!ctx) return finish();
  const left = Math.min(pane.left, tile.left);
  const right = Math.max(pane.right, tile.right);
  const scale = Math.min(window.devicePixelRatio, 1.5);
  canvas.width = Math.ceil((right - left) * scale);
  canvas.height = Math.ceil((pane.bottom - tile.top) * scale);
  Object.assign(canvas.style, {
    left: left + "px", top: tile.top + "px",
    width: canvas.width / scale + "px", height: canvas.height / scale + "px",
  });

  // Neighbouring panes often have identical backgrounds. A subtle edge
  // keeps the moving surface distinct as it passes over them.
  ctx.strokeStyle = ctx.fillStyle = getComputedStyle(canvas).color;
  ctx.lineWidth = scale;
  ctx.lineJoin = "round";
  const rows = Math.min(image.naturalHeight, Math.ceil(pane.height * scale));
  const start = performance.now();
  let frame: number;
  const draw = (now: number) => {
    const progress = Math.min(1, Math.max(0, (now - start) / 480));
    const time = restore ? 1 - progress : progress;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let line = genieLine(pane, tile, 0, time);
    const first = line.y;
    const last = genieLine(pane, tile, 1, time).y;
    const radius = 16 - 10 * ease(time);
    const outline = new Path2D();
    for (const side of [0, 1]) {
      for (let i = 0; i <= 128; i++) {
        // Sample more densely near the rounded corners.
        const row = ease(side ? 1 - i / 128 : i / 128);
        const edge = genieLine(pane, tile, row, time);
        const distance = Math.min(edge.y - first, last - edge.y, radius);
        const inset = radius - Math.sqrt(distance * (2 * radius - distance));
        const x = edge.left + (side ? edge.width - inset : inset);
        outline.lineTo((x - left) * scale, (edge.y - tile.top) * scale);
      }
    }
    outline.closePath();
    ctx.save();
    ctx.clip(outline);
    let top = Math.round((line.y - tile.top) * scale);
    let source = 0;
    for (let i = 1; i <= rows; i++) {
      const next = genieLine(pane, tile, i / rows, time);
      const bottom = Math.round((next.y - tile.top) * scale);
      // Combine compressed strips into one sample per physical pixel. Shared
      // integer edges avoid the hairlines between antialiased drawImage calls.
      if (bottom > top) {
        const end = image.naturalHeight * i / rows;
        ctx.drawImage(image, 0, source, image.naturalWidth, end - source,
          (line.left - left) * scale, top, line.width * scale, bottom - top);
        source = end;
        top = bottom;
      }
      line = next;
    }
    ctx.restore();
    const lift = ease(time / 0.24);
    ctx.globalAlpha = 0.06 * lift;
    ctx.fill(outline);
    ctx.globalAlpha = 0.18 * lift;
    ctx.stroke(outline);
    ctx.globalAlpha = 1;
    if (progress < 1) frame = requestAnimationFrame(draw);
    else finish();
  };
  draw(start);
  return () => cancelAnimationFrame(frame);
}
