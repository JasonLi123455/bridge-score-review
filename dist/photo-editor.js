(function installPhotoEditor(root) {
  "use strict";

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const svgSpace = "http://www.w3.org/2000/svg";

  function readBitmap(image) {
    const scale = Math.min(1, 1300 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.round(image.naturalWidth * scale);
    const height = Math.round(image.naturalHeight * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", {willReadFrequently: true});
    context.drawImage(image, 0, 0, width, height);
    const rgba = context.getImageData(0, 0, width, height).data;
    const gray = Uint8Array.from({length: width * height}, (_, i) =>
      (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8);
    return {width, height, gray};
  }

  function nearbyLines(bitmap, point, neighbor, horizontal, radius) {
    const {width, height, gray} = bitmap;
    const crossSize = horizontal ? height : width;
    const spanSize = horizontal ? width : height;
    const start = horizontal ? point.x * width : point.y * height;
    const center = horizontal ? point.y * height : point.x * width;
    const deltaX = (neighbor.x - point.x) * width;
    const deltaY = (neighbor.y - point.y) * height;
    const along = horizontal ? deltaX : deltaY;
    const inward = along < 0 ? -1 : 1;
    const slope = Math.abs(along) > 8 ? clamp((horizontal ? deltaY : deltaX) / along, -.34, .34) : 0;
    const range = clamp(Math.abs(along) * .38, spanSize * .085, spanSize * .21);
    const bands = [];
    const edge = clamp(Math.round(Math.min(width, height) / 245), 2, 5);
    const sample = horizontal ? (span, cross) => gray[cross * width + span] : (span, cross) => gray[span * width + cross];
    const spans = Array.from({length: 38}, (_, i) => Math.round(start + inward * (i - 6) * range / 31))
      .filter((value) => value >= 0 && value < spanSize);
    for (let offset = -radius; offset <= radius; offset++) {
      let best;
      for (const tilt of [-.12, -.06, 0, .06, .12]) {
        const lineSlope = slope + tilt;
        let hits = 0;
        let count = 0;
        for (const span of spans) {
          const cross = Math.round(center + offset + lineSlope * (span - start));
          if (cross < edge || cross >= crossSize - edge) continue;
          count++;
          const dark = Math.min(sample(span, cross), sample(span, cross - 1), sample(span, cross + 1));
          const background = (sample(span, cross - edge) + sample(span, cross + edge)) / 2;
          if (background - dark >= 13) hits++;
        }
        const strength = count >= 21 ? hits / count - Math.abs(tilt) * .28 : 0;
        if (!best || strength > best.strength) best = {offset, strength, lineSlope};
      }
      if (best.strength >= .51) bands.push(best);
    }
    const lines = [];
    for (const line of bands.sort((a, b) => (b.strength - .23 * Math.abs(b.offset) / radius)
      - (a.strength - .23 * Math.abs(a.offset) / radius))) {
      if (lines.some((accepted) => Math.abs(accepted.offset - line.offset) <= edge)) continue;
      lines.push({...line, span: start, center: center + line.offset, horizontal});
      if (lines.length === 4) break;
    }
    return lines;
  }

  function intersection(point, horizontal, vertical, width, height) {
    const x = point.x * width;
    const y = point.y * height;
    if (!horizontal || !vertical) return {
      x: (vertical?.center ?? x) / width, y: (horizontal?.center ?? y) / height,
    };
    const offsetX = (vertical.offset + vertical.lineSlope * horizontal.offset)
      / (1 - horizontal.lineSlope * vertical.lineSlope);
    return {x: (x + offsetX) / width, y: (y + horizontal.offset + horizontal.lineSlope * offsetX) / height};
  }

  function create(elements, {corners, editable, move, commit}) {
    const {viewport, frame, image, polygon, guides, loupe, handles, snap, zoom, overview, region, zoomIn, zoomOut, focus} = elements;
    const view = {scale: 1, x: 0, y: 0, base: 1, fit: 1};
    const pointers = new Map();
    let bitmap;
    let drag = null;
    let pointerUpdate = 0;
    let pinch;

    const width = () => image.naturalWidth * view.scale;
    const height = () => image.naturalHeight * view.scale;
    const point = (event) => {
      const box = viewport.getBoundingClientRect();
      return {x: event.clientX - box.left, y: event.clientY - box.top};
    };
    const editPoint = ({x, y}) => ({x: clamp(x, .005, .995), y: clamp(y, .005, .995)});

    function paint() {
      const outline = corners();
      if (!outline) return;
      polygon.setAttribute("points", outline.map(({x, y}) => `${x * 1000},${y * 1000}`).join(" "));
      handles.forEach((handle, i) => {
        handle.style.left = `${outline[i].x * 100}%`;
        handle.style.top = `${outline[i].y * 100}%`;
      });
    }

    function position() {
      if (!image.naturalWidth || !viewport.clientWidth || !viewport.clientHeight) return;
      const margin = 54;
      view.x = clamp(view.x, Math.min(viewport.clientWidth - width(), margin - width()), viewport.clientWidth - margin);
      view.y = clamp(view.y, Math.min(viewport.clientHeight - height(), margin - height()), viewport.clientHeight - margin);
      Object.assign(frame.style, {width: `${width()}px`, height: `${height()}px`, left: `${view.x}px`, top: `${view.y}px`});
      zoom.textContent = `${Math.round(view.scale / view.base * 100)}%`;
    }

    function fit(entire) {
      const screenWidth = viewport.clientWidth;
      const screenHeight = viewport.clientHeight;
      if (!image.naturalWidth || !screenWidth || !screenHeight) return;
      const screenMargin = screenWidth < 480 ? 34 : 62;
      view.base = Math.min((screenWidth - screenMargin) / image.naturalWidth,
        (screenHeight - screenMargin) / image.naturalHeight);
      const outline = corners();
      if (entire || !outline) {
        view.scale = view.base;
        view.x = (screenWidth - width()) / 2;
        view.y = (screenHeight - height()) / 2;
      } else {
        const xs = outline.map(({x}) => x);
        const ys = outline.map(({y}) => y);
        const left = Math.min(...xs);
        const right = Math.max(...xs);
        const top = Math.min(...ys);
        const bottom = Math.max(...ys);
        view.fit = clamp(Math.min(view.base * 5,
          (screenWidth - screenMargin) / (image.naturalWidth * (right - left)),
          (screenHeight - screenMargin) / (image.naturalHeight * (bottom - top))), view.base, view.base * 5);
        view.scale = view.fit;
        view.x = screenWidth / 2 - width() * (left + right) / 2;
        view.y = screenHeight / 2 - height() * (top + bottom) / 2;
      }
      position();
      paint();
    }

    function zoomAt(scale, from, to = from) {
      const next = clamp(scale, view.base * .85, Math.max(2, view.base * 12));
      const ratio = next / view.scale;
      view.x = to.x - (from.x - view.x) * ratio;
      view.y = to.y - (from.y - view.y) * ratio;
      view.scale = next;
      position();
    }

    function centeredZoom(factor) {
      zoomAt(view.scale * factor, {x: viewport.clientWidth / 2, y: viewport.clientHeight / 2});
    }

    function show(source) {
      clearGuides();
      if (image.getAttribute("src") !== source) {
        bitmap = null;
        image.src = source;
      } else if (image.complete) fit(false);
    }

    function clearGuides() {
      guides.replaceChildren();
      loupe.hidden = true;
      handles.forEach((handle) => handle.classList.remove("snapped"));
    }

    function drawGuides(lines, selected) {
      guides.replaceChildren(...lines.map((boundary) => {
        const {horizontal, lineSlope, span, center} = boundary;
        const spanSize = horizontal ? bitmap.width : bitmap.height;
        const crossSize = horizontal ? bitmap.height : bitmap.width;
        const line = document.createElementNS(svgSpace, "line");
        const start = span - spanSize * .24;
        const end = span + spanSize * .24;
        const cross = (position) => (center + (position - span) * lineSlope) / crossSize * 1000;
        const normalized = (position) => position / spanSize * 1000;
        line.setAttribute("x1", horizontal ? normalized(start) : cross(start));
        line.setAttribute("x2", horizontal ? normalized(end) : cross(end));
        line.setAttribute("y1", horizontal ? cross(start) : normalized(start));
        line.setAttribute("y2", horizontal ? cross(end) : normalized(end));
        if (selected.includes(boundary)) line.classList.add("snapped");
        return line;
      }));
    }

    function showLoupe(next, cursor) {
      const span = clamp(loupe.width / (view.scale * 2.3), 24, 280);
      const context = loupe.getContext("2d");
      const middle = loupe.width / 2;
      context.clearRect(0, 0, loupe.width, loupe.height);
      context.drawImage(image, next.x * image.naturalWidth - span / 2, next.y * image.naturalHeight - span / 2,
        span, span, 0, 0, loupe.width, loupe.height);
      context.beginPath();
      context.moveTo(middle, middle - 14);
      context.lineTo(middle, middle + 14);
      context.moveTo(middle - 14, middle);
      context.lineTo(middle + 14, middle);
      for (const [strokeStyle, lineWidth] of [["#102a38", 4], ["#8ef3ff", 1.5]]) {
        Object.assign(context, {strokeStyle, lineWidth});
        context.stroke();
      }
      loupe.classList.toggle("left", cursor.x > viewport.clientWidth / 2);
      loupe.hidden = false;
    }

    function candidates(proposed, index, outline) {
      bitmap ??= readBitmap(image);
      const horizontal = nearbyLines(bitmap, proposed, outline[index ^ 1], true,
        clamp(Math.ceil(23 * bitmap.height / height()), 4, 30));
      const vertical = nearbyLines(bitmap, proposed, outline[index ^ 3], false,
        clamp(Math.ceil(23 * bitmap.width / width()), 4, 30));
      const nearest = (lines, pixels, size) => lines.filter(({offset}) => Math.abs(offset) * pixels / size <= 12)
        .sort((a, b) => (Math.abs(a.offset) - 7 * a.strength) - (Math.abs(b.offset) - 7 * b.strength))[0];
      return {lines: [...horizontal, ...vertical], row: nearest(horizontal, height(), bitmap.height),
        column: nearest(vertical, width(), bitmap.width)};
    }

    function preview(index) {
      const outline = corners();
      if (!outline || !snap.checked || !image.naturalWidth) return;
      drawGuides(candidates(outline[index], index, outline).lines, []);
    }

    function moveHandle(event) {
      if (!drag || !editable()) return;
      const cursor = point(event);
      const proposed = editPoint({x: (cursor.x - drag.offsetX - view.x) / width(),
        y: (cursor.y - drag.offsetY - view.y) / height()});
      const outline = corners();
      if (!outline) return;
      let next = proposed;
      if (snap.checked && !event.altKey) {
        const {lines, row, column} = candidates(proposed, drag.index, outline);
        next = editPoint(intersection(proposed, row, column, bitmap.width, bitmap.height));
        drawGuides(lines, [row, column]);
        handles[drag.index].classList.toggle("snapped", Boolean(row || column));
      } else {
        guides.replaceChildren();
        handles[drag.index].classList.remove("snapped");
      }
      showLoupe(next, cursor);
      move(drag.index, next);
      drag.changed = true;
      paint();
    }

    handles.forEach((handle, index) => {
      handle.addEventListener("pointerdown", (event) => {
        if (!editable() || drag || !corners() || !image.naturalWidth) return;
        const cursor = point(event);
        const current = corners()[index];
        drag = {index, pointer: event.pointerId, changed: false,
          offsetX: cursor.x - view.x - current.x * width(), offsetY: cursor.y - view.y - current.y * height()};
        handle.setPointerCapture(event.pointerId);
        preview(index);
      });
      handle.addEventListener("pointermove", (event) => {
        if (event.pointerId !== drag?.pointer) return;
        if (pointerUpdate) cancelAnimationFrame(pointerUpdate);
        pointerUpdate = requestAnimationFrame(() => {
          pointerUpdate = 0;
          moveHandle(event);
        });
      });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
        handle.addEventListener(type, (event) => {
          if (event.pointerId !== drag?.pointer) return;
          const pending = Boolean(pointerUpdate);
          if (pointerUpdate) cancelAnimationFrame(pointerUpdate);
          pointerUpdate = 0;
          if (type === "pointerup" && (pending || drag.changed)) moveHandle(event);
          if (drag.changed) commit();
          drag = null;
          clearGuides();
        });
      }
      handle.addEventListener("keydown", (event) => {
        const shift = {ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0]}[event.key];
        if (!shift || !editable() || !corners()) return;
        event.preventDefault();
        const step = event.shiftKey ? 8 : 1;
        const current = corners()[index];
        move(index, editPoint({x: current.x + shift[0] * step / width(), y: current.y + shift[1] * step / height()}));
        paint();
        commit();
      });
    });

    function fingers() {
      const [a, b] = pointers.values();
      if (!b) return null;
      return {center: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}, distance: Math.hypot(a.x - b.x, a.y - b.y)};
    }

    viewport.addEventListener("pointerdown", (event) => {
      if (event.target.closest("[data-corner]") || drag || pointers.size >= 2) return;
      pointers.set(event.pointerId, point(event));
      pinch = fingers();
      viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener("pointermove", (event) => {
      const before = pointers.get(event.pointerId);
      if (!before) return;
      const cursor = point(event);
      pointers.set(event.pointerId, cursor);
      if (pinch) {
        const next = fingers();
        if (pinch.distance && next.distance) zoomAt(view.scale * next.distance / pinch.distance, pinch.center, next.center);
        pinch = next;
      } else {
        view.x += cursor.x - before.x;
        view.y += cursor.y - before.y;
        position();
      }
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      viewport.addEventListener(type, ({pointerId}) => {
        if (pointers.delete(pointerId)) pinch = fingers();
      });
    }
    viewport.addEventListener("wheel", (event) => {
      if (drag) return;
      event.preventDefault();
      zoomAt(view.scale * (event.deltaY > 0 ? 1 / 1.15 : 1.15), point(event));
    }, {passive: false});

    image.addEventListener("load", () => fit(false));
    new ResizeObserver(() => fit(false)).observe(viewport);
    overview.addEventListener("click", () => fit(true));
    region.addEventListener("click", () => fit(false));
    zoomIn.addEventListener("click", () => centeredZoom(1.35));
    zoomOut.addEventListener("click", () => centeredZoom(1 / 1.35));
    snap.addEventListener("change", clearGuides);
    focus.forEach((button, index) => button.addEventListener("click", () => {
      const corner = corners()?.[index];
      if (!corner) return;
      view.scale = Math.max(view.scale, view.fit * 2.25);
      view.x = viewport.clientWidth / 2 - corner.x * width();
      view.y = viewport.clientHeight / 2 - corner.y * height();
      position();
      handles[index].focus({preventScroll: true});
      preview(index);
    }));
    return Object.freeze({show, paint, fit: () => fit(false)});
  }

  root.BridgePhotoEditor = Object.freeze({create});
})(globalThis);
