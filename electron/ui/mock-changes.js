'use strict';

function mockTextValue(text) {
  return text.replace(/\r\n?/g, '\n');
}

function mockChangedLines(original, current) {
  const before = mockTextValue(original).split('\n');
  const after = mockTextValue(current).split('\n');
  let start = 0;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  while (start < oldEnd && start < newEnd && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (start === oldEnd && start === newEnd) return [];

  const width = newEnd - start + 1;
  const cells = (oldEnd - start + 1) * width;
  // Keep the editor responsive when a large pasted block changes at once.
  if (cells > 250000) return [{ start, end: Math.max(newEnd, start + 1) }];
  const matches = new Uint32Array(cells);
  const offset = (oldLine, newLine) => (oldLine - start) * width + newLine - start;
  for (let oldLine = oldEnd - 1; oldLine >= start; oldLine--) {
    for (let newLine = newEnd - 1; newLine >= start; newLine--) {
      matches[offset(oldLine, newLine)] = before[oldLine] === after[newLine] ? 1 + matches[offset(oldLine + 1, newLine + 1)] :
        Math.max(matches[offset(oldLine + 1, newLine)], matches[offset(oldLine, newLine + 1)]);
    }
  }

  const ranges = [];
  let oldLine = start;
  let newLine = start;
  while (oldLine < oldEnd || newLine < newEnd) {
    if (oldLine < oldEnd && newLine < newEnd && before[oldLine] === after[newLine]) {
      oldLine++;
      newLine++;
      continue;
    }
    const changeStart = newLine;
    const beforeStart = oldLine;
    while (oldLine < oldEnd || newLine < newEnd) {
      if (oldLine < oldEnd && newLine < newEnd && before[oldLine] === after[newLine]) break;
      if (newLine === newEnd || oldLine < oldEnd && matches[offset(oldLine + 1, newLine)] >= matches[offset(oldLine, newLine + 1)]) oldLine++;
      else newLine++;
    }
    const removed = changeStart === newLine && beforeStart !== oldLine;
    ranges.push({ start: changeStart, end: newLine, removed });
  }
  return ranges;
}

function installMockChangedLines(textarea, gutter) {
  let ranges = [];
  let lastOriginal;
  let lastCurrent;
  function draw() {
    if (gutter.hidden) return;
    const style = getComputedStyle(textarea);
    const rowHeight = parseFloat(style.lineHeight);
    const top = parseFloat(style.paddingTop) - textarea.scrollTop;
    const visibleHeight = textarea.clientHeight;
    const marks = [];
    for (const { start, end, removed } of ranges) {
      const from = top + start * rowHeight;
      const to = removed ? from + 3 : top + end * rowHeight;
      if (to <= 0 || from >= visibleHeight) continue;
      const mark = document.createElement('span');
      mark.dataset.line = String(start + 1);
      mark.toggleAttribute('data-removed', Boolean(removed));
      mark.style.top = `${Math.max(from, 0)}px`;
      mark.style.height = `${Math.min(to, visibleHeight) - Math.max(from, 0)}px`;
      marks.push(mark);
    }
    gutter.replaceChildren(...marks);
  }
  textarea.addEventListener('scroll', draw);
  new ResizeObserver(draw).observe(textarea);
  return (current, original) => {
    if (current === lastCurrent && original === lastOriginal) return;
    lastCurrent = current;
    lastOriginal = original;
    ranges = current === undefined || original === current ? [] : mockChangedLines(original ?? '', current);
    gutter.hidden = !ranges.length;
    if (gutter.hidden) gutter.replaceChildren();
    else draw();
  };
}
