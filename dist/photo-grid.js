(function installPhotoGrid(root) {
  "use strict";

  function imageCanvas(image, limit) {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const scale = Math.min(1, limit / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function thinInk(canvas) {
    const {width, height} = canvas;
    const rgba = canvas.getContext("2d", {willReadFrequently: true}).getImageData(0, 0, width, height).data;
    const gray = new Uint8Array(width * height);
    const integral = new Uint32Array((width + 1) * (height + 1));
    const stride = width + 1;
    for (let y = 0; y < height; y++) {
      let sum = 0;
      for (let x = 0; x < width; x++) {
        const at = y * width + x;
        const i = at * 4;
        const value = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
        gray[at] = value;
        sum += value;
        integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + sum;
      }
    }
    const ink = new Uint8Array(width * height);
    const radius = Math.max(5, Math.round(width / 86));
    for (let y = 0; y < height; y++) {
      const top = Math.max(0, y - radius);
      const bottom = Math.min(height, y + radius + 1);
      for (let x = 0; x < width; x++) {
        const left = Math.max(0, x - radius);
        const right = Math.min(width, x + radius + 1);
        const background = (integral[bottom * stride + right] - integral[bottom * stride + left]
          - integral[top * stride + right] + integral[top * stride + left])
          / ((right - left) * (bottom - top));
        const value = gray[y * width + x];
        ink[y * width + x] = background - value > 14 ? 1 : 0;
      }
    }
    return {width, height, gray, ink};
  }

  function projection(bitmap, alongX, sampleStart, sampleEnd, slope, center) {
    const {width, height, ink} = bitmap;
    const length = alongX ? height : width;
    const crossLength = alongX ? width : height;
    const output = new Float32Array(length);
    const radius = Math.max(1, Math.round(length / 660));
    const samples = Array.from({length: 43}, (_, i) =>
      Math.round(sampleStart + (sampleEnd - sampleStart) * i / 42))
      .filter((q) => q >= 0 && q < crossLength)
      .map((q) => ({q, offset: Math.round(slope * (q - center))}));
    for (let p = 0; p < length; p++) {
      let hits = 0;
      for (const {q, offset} of samples) {
        const position = p + offset;
        for (let shift = -radius; shift <= radius; shift++) {
          const near = position + shift;
          if (near < 0 || near >= length) continue;
          if (ink[alongX ? near * width + q : q * width + near]) {
            hits++;
            break;
          }
        }
      }
      output[p] = hits / samples.length;
    }
    return output;
  }

  function bestNear(profile, predicted, radius) {
    let position = Math.round(predicted);
    let score = -1;
    for (let p = Math.max(0, Math.ceil(predicted - radius)); p <= Math.min(profile.length - 1, Math.floor(predicted + radius)); p++) {
      const candidate = profile[p] - 0.12 * Math.abs(p - predicted) / Math.max(radius, 1);
      if (candidate > score) {score = candidate; position = p;}
    }
    return {position, score: Math.max(0, score)};
  }

  function strongestPattern(profile, offsets, bounds, bias) {
    const {startMin, startMax, stepMin, stepMax} = bounds;
    let best = null;
    const last = offsets[offsets.length - 1];
    for (let start = Math.round(startMin); start <= startMax; start++) {
      if (profile[start] < .35 || profile[start] + .001 < profile[start - 1]
        || profile[start] + .001 < profile[start + 1]) continue;
      for (let step = stepMin; step <= stepMax; step += .27) {
        if (start + step * last > profile.length - 3) break;
        const radius = Math.max(2, step * .30);
        const ending = bestNear(profile, start + step * last, radius);
        if (ending.score < .28) continue;
        let scoreSum = 0;
        let strong = 0;
        for (const offset of offsets) {
          const found = bestNear(profile, start + step * offset, radius);
          scoreSum += found.score;
          if (found.score >= .32) strong++;
        }
        if (strong < offsets.length * .83) continue;
        const merit = scoreSum / offsets.length + bias(profile, start, step);
        if (!best || merit > best.merit) best = {merit, start, step, radius, profile};
      }
    }
    return best;
  }

  function locate(image, boardCount) {
    // The complete preprinted 24-board scorecard has one common grid.
    if (boardCount !== 24) return null;
    const bitmap = thinInk(imageCanvas(image, 680));
    const {width, height} = bitmap;
    if (height < width * 1.05) return null;
    let rows = null;
    for (let step = -9; step <= 9; step++) {
      const slope = step * .014;
      const profile = projection(bitmap, true, width * .17, width * .86, slope, width / 2);
      const found = strongestPattern(profile, paperRowOffsets, {
        startMin: height * .065, startMax: height * .32, stepMin: height * .016, stepMax: height * .034,
      }, (values, start, spacing) => -.26 * bestNear(values, start - spacing, spacing * .22).score);
      if (found && (!rows || found.merit > rows.merit)) rows = {...found, slope};
    }
    if (!rows || rows.merit < .42) return null;

    const rowTop = rows.start;
    const rowBottom = bestNear(rows.profile, rows.start + 24 * rows.step, rows.radius).position;
    const centerY = (rowTop + rowBottom) / 2;
    let columns = null;
    for (let step = -9; step <= 9; step++) {
      const slope = step * .012;
      const profile = projection(bitmap, false, rowTop + 6, rowBottom - 6, slope, centerY);
      const found = strongestPattern(profile, resultColumnOffsets, {
        startMin: width * .018, startMax: width * .25, stepMin: width * .049, stepMax: width * .083,
      }, () => 0);
      if (found && (!columns || found.merit > columns.merit)) columns = {...found, slope};
    }
    if (!columns || columns.merit < .46) return null;
    const xLeft = bestNear(columns.profile, columns.start + resultColumnOffsets[3] * columns.step, columns.radius).position;
    const xRight = bestNear(columns.profile, columns.start + resultColumnOffsets[9] * columns.step, columns.radius).position;
    const meet = (xAtCenter, yAtCenter) => {
      const x = (xAtCenter + columns.slope * (yAtCenter - rows.slope * width / 2 - centerY))
        / (1 - columns.slope * rows.slope);
      const y = yAtCenter + rows.slope * (x - width / 2);
      return {x: x / width, y: y / height};
    };
    const corners = [meet(xLeft, rowTop), meet(xRight, rowTop), meet(xRight, rowBottom), meet(xLeft, rowBottom)];
    if (corners.some(({x,y}) => x <= 0 || x >= 1 || y <= 0 || y >= 1)) return null;
    const numberLeft = bestNear(columns.profile, columns.start, columns.radius).position;
    const numberRight = bestNear(columns.profile, columns.start + resultColumnOffsets[1] * columns.step, columns.radius).position;
    const numberCorners = [meet(numberLeft, rowTop), meet(numberRight, rowTop),
      meet(numberRight, rowBottom), meet(numberLeft, rowBottom)];
    return {corners, numberCorners};
  }

  const resultColumnOffsets = [0, .74, 1.46, ...Array.from({length: 11}, (_, i) => i + 2.46)];
  const paperRowOffsets = Array.from({length: 25}, (_, i) => i);

  function lineEnvelope(bitmap, horizontal, sampleStart, sampleEnd, span, center) {
    const size = horizontal ? bitmap.height : bitmap.width;
    const scores = new Float32Array(size);
    const slopes = new Float32Array(size);
    for (let angle = -span; angle <= span; angle += 1) {
      const slope = angle * .016;
      const values = projection(bitmap, horizontal, sampleStart, sampleEnd, slope, center);
      for (let position = 0; position < size; position++) {
        if (values[position] <= scores[position]) continue;
        scores[position] = values[position];
        slopes[position] = slope;
      }
    }
    return {scores, slopes};
  }

  function fittingPatterns(envelope, offsets, {startMin, startMax, stepMin, stepMax}, limit) {
    const {scores, slopes} = envelope;
    const end = offsets.at(-1);
    const results = [];
    for (let start = Math.round(startMin); start <= startMax; start++) {
      if (scores[start] < .44 || scores[start] < scores[start - 1] || scores[start] < scores[start + 1]) continue;
      for (let step = stepMin; step <= stepMax; step += .40) {
        for (let warp = -.24; warp <= .25; warp += .06) {
          const endAt = start + step * end / (1 + warp);
          if (endAt > scores.length - 2) continue;
          const radius = Math.max(2, step * .24);
          if (bestNear(scores, endAt, radius).score < .35) continue;
          let total = 0;
          let supported = 0;
          let previous = start - step;
          for (const index of offsets) {
            const match = bestNear(scores, start + step * index / (1 + warp * index / end), radius);
            if (match.position - previous < step * .32) {supported = 0; break;}
            previous = match.position;
            total += match.score;
            if (match.score >= .39) supported++;
          }
          if (supported < offsets.length * .8) continue;
          const merit = total / offsets.length;
          if (merit < .51 || results.length >= limit && merit <= results.at(-1).merit) continue;
          const match = results.findIndex((item) => Math.abs(item.start - start) < step * .55
            && Math.abs(item.endAt - endAt) < step * .65);
          if (match >= 0 && merit <= results[match].merit) continue;
          if (match >= 0) results.splice(match, 1);
          const lines = offsets.map((index) => {
            const {position, score} = bestNear(scores, start + step * index / (1 + warp * index / end), radius);
            return {position, score, slope: slopes[position]};
          });
          results.push({start, endAt, merit, lines});
          results.sort((a, b) => b.merit - a.merit);
          if (results.length > limit) results.pop();
        }
      }
    }
    return results;
  }

  function intersect(horizontal, vertical, centerX, centerY, width, height) {
    const {position: y0, slope: dy} = horizontal;
    const {position: x0, slope: dx} = vertical;
    const x = (x0 + dx * (y0 - centerY - dy * centerX)) / (1 - dx * dy);
    const y = y0 + dy * (x - centerX);
    return {x: x / width, y: y / height};
  }

  function alternateGrids(image, boardCount) {
    if (boardCount !== 24) return [];
    const bitmap = thinInk(imageCanvas(image, 680));
    const {width, height} = bitmap;
    if (height < width * 1.03) return [];
    const centerX = width / 2;
    const centerY = height * .43;
    const columnEnvelope = lineEnvelope(bitmap, false, height * .27, height * .58, 23, centerY);
    const columnBounds = {
      startMin: width * .007, startMax: width * .27, stepMin: width * .043, stepMax: width * .098,
    };
    const completeColumns = fittingPatterns(columnEnvelope, resultColumnOffsets, columnBounds, 5);
    const rowEnvelope = lineEnvelope(bitmap, true, width * .19, width * .80, 22, centerX);
    const rowBounds = {
      startMin: height * .035, startMax: height * .37, stepMin: height * .013, stepMax: height * .037,
    };
    const rows = fittingPatterns(rowEnvelope, paperRowOffsets, rowBounds, 9);
    const earlyRows = fittingPatterns(rowEnvelope, paperRowOffsets, {...rowBounds, startMax: height * .19}, 7);
    // A crop may lose the four comparison columns on the right while retaining the six score columns.
    const croppedColumns = fittingPatterns(columnEnvelope, resultColumnOffsets.slice(0, 10), columnBounds, 4);
    const build = (ranges, columns) => ranges.flatMap((row) => columns.flatMap((column) => {
      const top = row.lines[0];
      const bottom = row.lines.at(-1);
      const [numberLeft, numberRight, , left] = column.lines;
      const right = column.lines[9];
      const rectangle = (a, b) => [
        intersect(top, a, centerX, centerY, width, height), intersect(top, b, centerX, centerY, width, height),
        intersect(bottom, b, centerX, centerY, width, height), intersect(bottom, a, centerX, centerY, width, height),
      ];
      const corners = rectangle(left, right);
      const numberCorners = rectangle(numberLeft, numberRight);
      if (corners.some(({x,y}) => x <= 0 || x >= 1 || y <= 0 || y >= 1)) return [];
      if (corners[1].x - corners[0].x < .18 || corners[2].x - corners[3].x < .18) return [];
      return [{corners, numberCorners, merit: row.merit + column.merit}];
    })).sort((a, b) => b.merit - a.merit);
    const primary = build(rows, completeColumns).slice(0, 16);
    const early = build(earlyRows, [...completeColumns.slice(0, 2), ...croppedColumns.slice(0, 2)]).filter((candidate) =>
      !primary.some((existing) => candidate.numberCorners.every(({x, y}, index) =>
        Math.abs(x - existing.numberCorners[index].x) < .012 && Math.abs(y - existing.numberCorners[index].y) < .012)));
    return [...primary, ...early.slice(0, 12)];
  }

  function lineBetween(bitmap, alongX, estimated, radius, low, high) {
    const {width, ink} = bitmap;
    let best = {position: Math.round(estimated), score: 0};
    for (let p = Math.max(1, Math.round(estimated - radius));
      p < Math.min(alongX ? bitmap.height : bitmap.width, estimated + radius); p++) {
      let hits = 0;
      let count = 0;
      for (let q = Math.round(low); q < high; q += 2) {
        const index = alongX ? p * width + q : q * width + p;
        hits += ink[index];
        count++;
      }
      const score = hits / count - .14 * Math.abs(p - estimated) / radius;
      if (score > best.score) best = {position: p, score};
    }
    return best.score >= .32 ? best.position : Math.round(estimated);
  }

  function cells(grid, boardCount, expanded = false) {
    const bitmap = thinInk(grid);
    const {width, height, ink} = bitmap;
    const columnWidth = width / 6;
    const rowHeight = height / boardCount;
    return Array.from({length: boardCount}, (_, row) => {
      const columns = Array.from({length: 7}, (_, index) => index === 0 ? 0 : index === 6 ? width :
        lineBetween(bitmap, false, index * columnWidth, 15,
          Math.max(0, (row - 1) * rowHeight), Math.min(height, (row + 2) * rowHeight)));
      return Array.from({length: 6}, (_, column) => {
        const left = Math.max(0, columns[column] + (expanded ? 1 : 6));
        const right = Math.min(width, columns[column + 1] + (expanded && column === 0 ? 16 : expanded ? -1 : -6));
        const narrowInset = column === 1 ? 5 : 3;
        const inset = expanded ? 1 : narrowInset;
        const top = (row === 0 ? 0 : lineBetween(bitmap, true, row * rowHeight, rowHeight * .26, left, right)) + inset;
        const bottom = (row + 1 === boardCount ? height :
          lineBetween(bitmap, true, (row + 1) * rowHeight, rowHeight * .26, left, right)) - inset;
        const canvas = document.createElement("canvas");
        canvas.width = right - left;
        canvas.height = bottom - top;
        canvas.getContext("2d").drawImage(grid, left, top, canvas.width, canvas.height,
          0, 0, canvas.width, canvas.height);
        let marks = 0;
        for (let y = top; y < bottom; y++)
          for (let x = left; x < right; x++) marks += ink[y * width + x];
        return {canvas, ink: marks / (canvas.width * canvas.height)};
      });
    });
  }

  function scoreProjection(corners) {
    const [a, b, c, d] = corners;
    const sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y;
    const dx1 = b.x - c.x, dx2 = d.x - c.x;
    const dy1 = b.y - c.y, dy2 = d.y - c.y;
    const denominator = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(denominator) < 1e-8) return null;
    const g = (sx * dy2 - dx2 * sy) / denominator;
    const h = (dx1 * sy - sx * dy1) / denominator;
    const xu = b.x * (1 + g) - a.x, xv = d.x * (1 + h) - a.x;
    const yu = b.y * (1 + g) - a.y, yv = d.y * (1 + h) - a.y;
    return (u, v) => {
      const z = 1 + g * u + h * v;
      return {x: (a.x + xu * u + xv * v) / z, y: (a.y + yu * u + yv * v) / z};
    };
  }

  function scoreFrame(corners, left, top, right, bottom) {
    const project = scoreProjection(corners);
    return project && [[left, top], [right, top], [right, bottom], [left, bottom]].map(([u, v]) => project(u, v));
  }

  function scoreNumberCorners(corners) {
    return scoreFrame(corners, -2.46 / 6, 0, -1.72 / 6, 1);
  }

  function validScoreCorners(corners) {
    if (!Array.isArray(corners) || corners.length !== 4 || corners.some(({x, y}) =>
      !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) return false;
    return corners.every((a, index) => {
      const b = corners[(index + 1) % 4], c = corners[(index + 2) % 4];
      return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > .002;
    });
  }

  function scoreScale(corners) {
    return {
      col: ((corners[1].x - corners[0].x) + (corners[2].x - corners[3].x)) / 12,
      row: ((corners[3].y - corners[0].y) + (corners[2].y - corners[1].y)) / 48,
    };
  }

  function alignmentBitmap(image) {
    const bitmap = thinInk(imageCanvas(image, 1100));
    const {width, height, ink} = bitmap;
    // One-pixel tolerance helps faded, antialiased or slightly skewed rules.
    const expanded = new Uint8Array(ink.length);
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      expanded[p] = ink[p] || ink[p - 1] || ink[p + 1] || ink[p - width] || ink[p + width]
        || ink[p - width - 1] || ink[p - width + 1] || ink[p + width - 1] || ink[p + width + 1];
    }
    return {width, height, ink: expanded};
  }

  function alignmentSample(bitmap, project, u, v) {
    const point = project(u, v);
    const x = Math.round(point.x * (bitmap.width - 1));
    const y = Math.round(point.y * (bitmap.height - 1));
    return x >= 0 && x < bitmap.width && y >= 0 && y < bitmap.height ? bitmap.ink[y * bitmap.width + x] : 0;
  }

  function scoreGridEvidence(bitmap, corners, numberCorners) {
    if (!validScoreCorners(corners) || !validScoreCorners(numberCorners)) return null;
    const project = scoreProjection(corners), expected = scoreNumberCorners(corners);
    const {col, row} = scoreScale(corners);
    if (!project || !expected || col < .025 || row < .008) return null;
    const numberOffset = Math.max(...numberCorners.map((p, i) => Math.max(
      Math.abs(p.x - expected[i].x) / col, Math.abs(p.y - expected[i].y) / row)));
    const coverage = (vertical, fraction, offset = 0) => {
      let sum = 0;
      for (let i = 1; i < 50; i++) {
        const along = i / 50;
        sum += alignmentSample(bitmap, project, vertical ? fraction + offset : along, vertical ? along : fraction + offset);
      }
      return sum / 49;
    };
    // Small printing/paper undulation is also tolerated by the existing per-cell
    // cropper. Look only within a small fraction of each nominal rule.
    const nearCoverage = (vertical, fraction, radius) => Math.max(
      coverage(vertical, fraction), coverage(vertical, fraction, -radius), coverage(vertical, fraction, radius));
    const columns = Array.from({length: 7}, (_, i) => nearCoverage(true, i / 6, .08 / 6));
    const rows = Array.from({length: 25}, (_, i) => nearCoverage(false, i / 24, .15 / 24));
    const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
    // The reported number lane must have the correct fixed template position relative
    // to the six result columns. Otherwise a neighbouring, equally spaced grid can
    // pass number OCR while selecting the wrong score columns.
    const columnAverage = average(columns), rowAverage = average(rows);
    const supportedColumns = columns.filter(value => value >= .32).length;
    const supportedRows = rows.filter(value => value >= .27).length;
    return {numberOffset, columnAverage, rowAverage, supportedColumns, supportedRows,
      pass: numberOffset <= .45 && columnAverage >= .43 && rowAverage >= .38
        && supportedColumns >= 6 && supportedRows >= 19};
  }

  function possibleCroppedScoreGrid(corners) {
    const full = scoreFrame(corners, -2.46 / 6, -.09, 1 + 4 / 6, 1.24);
    return Boolean(full && full.some(({x, y}) => x < -.025 || x > 1.025 || y < -.035 || y > 1.035));
  }

  function localProfile(bitmap, project, vertical) {
    const count = vertical ? 601 : 901;
    const low = vertical ? -4 : -3, high = vertical ? 11 : 27;
    const divisions = vertical ? 6 : 24;
    const result = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const across = (low + (high - low) * i / (count - 1)) / divisions;
      let sum = 0;
      for (let j = 0; j < 100; j++) {
        const t = j / 99;
        const along = vertical ? .045 + .91 * t : -.43 + 2.03 * t;
        sum += alignmentSample(bitmap, project, vertical ? across : along, vertical ? along : across);
      }
      result[i] = sum / 100;
    }
    return result.map((value, i) => Math.max(value, result[i - 1] || 0, result[i + 1] || 0));
  }

  function nearbyPatterns(profile, count, maximum, limit, header) {
    const low = count === 24 ? -3 : -4, high = count === 24 ? 27 : 11;
    const sample = position => {
      const i = (position - low) * (profile.length - 1) / (high - low);
      if (i < 0 || i > profile.length - 1) return 0;
      const a = Math.floor(i), f = i - a;
      return profile[a] * (1 - f) + (profile[a + 1] ?? profile[a]) * f;
    };
    const candidates = [];
    for (let start = -maximum; start <= maximum + .001; start += .15) {
      for (let end = count - maximum; end <= count + maximum + .001; end += .15) {
        if (end - start < count - 3) continue;
        const spacing = (end - start) / count;
        let sum = 0;
        for (let i = 0; i <= count; i++) sum += sample(start + i * spacing);
        const score = sum / (count + 1) + .06 * Math.min(sample(start), sample(end))
          - (header ? .12 * sample(start - spacing) : 0)
          - .012 * (start * start + (end - count) ** 2);
        candidates.push({start, end, score});
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const distinct = [];
    for (const candidate of candidates) {
      if (distinct.every(other => Math.max(Math.abs(candidate.start - other.start), Math.abs(candidate.end - other.end)) > .30)) {
        distinct.push(candidate);
        if (distinct.length === limit) break;
      }
    }
    return distinct;
  }

  function refineScoreGrid(bitmap, corners) {
    const project = validScoreCorners(corners) && scoreProjection(corners);
    if (!project) return [];
    const rows = nearbyPatterns(localProfile(bitmap, project, false), 24, 2.25, 5, true);
    const columns = nearbyPatterns(localProfile(bitmap, project, true), 6, 1.35, 4, false);
    return rows.flatMap(row => columns.map(col => {
      const outline = scoreFrame(corners, col.start / 6, row.start / 24, col.end / 6, row.end / 24);
      return {corners: outline, numberCorners: outline && scoreNumberCorners(outline), merit: .65 * row.score + .35 * col.score};
    })).filter(grid => validScoreCorners(grid.corners) && validScoreCorners(grid.numberCorners))
      .sort((a, b) => b.merit - a.merit).slice(0, 12);
  }

  root.BridgePhotoGrid = Object.freeze({locate, alternateGrids, cells, alignmentBitmap, scoreGridEvidence,
    scoreNumberCorners, validScoreCorners, scoreScale, possibleCroppedScoreGrid, refineScoreGrid});
})(globalThis);
