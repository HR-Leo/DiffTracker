// Keep the whole current file in one native text control. Line numbers and
// diff backgrounds live outside it so refreshing them cannot reset Undo, the
// selection or an in-progress IME composition.
window.createCurrentTextEditor = function (surface, original, current) {
    const before = column(original);
    const after = column(current);
    let changes = [];
    let split = true;

    function column(input) {
        const marks = input.parentElement.querySelector('.line-marks');
        const mirror = input.parentElement.querySelector('.line-metrics');
        const side = { input, starts: [0], marks, mirror, expectedScroll: undefined };
        input.addEventListener('scroll', () => {
            paint(side);
            const requested = side.expectedScroll;
            side.expectedScroll = undefined;
            if (split && input.scrollTop !== requested) { align(side); }
        });
        return side;
    }

    function setLines(side, wrap) {
        const { input, mirror } = side;
        const text = input.value;
        const wrapping = wrap ? 'soft' : 'off';
        if (input.wrap !== wrapping) { input.wrap = wrapping; }
        side.starts = [0];
        for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
            side.starts.push(i + 1);
        }
        // A single text node supplies browser line measurements for soft wrap.
        // The final zero-width character gives an empty last line a position.
        mirror.textContent = wrap ? text + '\u200b' : '';
        side.lineHeight = parseFloat(window.getComputedStyle(input).lineHeight);
        side.top = parseFloat(window.getComputedStyle(input).paddingTop);
    }

    function rowTop(side, row) {
        if (row <= 0) { return 0; }
        if (!side.mirror.firstChild) { return row * side.lineHeight; }
        const node = side.mirror.firstChild;
        if (row >= side.starts.length) { return side.mirror.offsetHeight; }
        const range = document.createRange();
        range.setStart(node, side.starts[row]);
        range.collapse(true);
        const top = range.getBoundingClientRect().top;
        range.setStart(node, 0);
        range.collapse(true);
        return top - range.getBoundingClientRect().top;
    }

    function firstRow(side) {
        const y = Math.max(0, side.input.scrollTop - side.top);
        let lo = 0;
        let hi = side.starts.length;
        while (lo + 1 < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (rowTop(side, mid) <= y) { lo = mid; }
            else { hi = mid; }
        }
        return lo;
    }

    // Keep source offsets independent of removed rows and collapsed context.
    function readChanges(meta) {
        const ranges = [];
        for (const hunk of meta?.hunks ?? []) {
            let oldRow = Math.max(0, hunk.deletionStart - 1);
            let newRow = Math.max(0, hunk.additionStart - 1);
            for (const part of hunk.hunkContent) {
                if (part.type === 'context') {
                    oldRow += part.lines.length;
                    newRow += part.lines.length;
                    continue;
                }
                const removed = part.deletions.length;
                const added = part.additions.length;
                ranges.push({ oldRow, newRow, removed, added });
                oldRow += removed;
                newRow += added;
            }
        }
        return ranges;
    }

    function rangeOn(side, change) {
        return side === before
            ? [change.oldRow, change.removed, change.newRow, change.added]
            : [change.newRow, change.added, change.oldRow, change.removed];
    }

    function align(side) {
        const other = side === before ? after : before;
        const row = firstRow(side);
        let target = row;
        for (const change of changes) {
            const [start, count, dest, length] = rangeOn(side, change);
            if (row < start) { break; }
            if (row < start + count) {
                target = dest + Math.min(row - start, Math.max(0, length - 1));
                break;
            }
            target = dest + length + row - start - count;
        }
        const delta = side.input.scrollTop - rowTop(side, row);
        other.input.scrollTop = rowTop(other, Math.min(target, other.starts.length - 1)) + delta;
        other.expectedScroll = other.input.scrollTop;
        paint(other);
    }

    function paint(side) {
        if (surface.hidden || !side.input.clientHeight) { return; }
        const { input, marks, starts } = side;
        const fragment = document.createDocumentFragment();
        let index = 0;
        for (let row = firstRow(side); row < starts.length; row++) {
            const y = rowTop(side, row);
            const top = y + side.top - input.scrollTop;
            if (top > input.clientHeight) { break; }
            const mark = document.createElement('div');
            mark.style.top = top + 'px';
            mark.style.height = rowTop(side, row + 1) - y + 'px';
            mark.textContent = String(row + 1);
            while (index < changes.length) {
                const [start, count, , otherCount] = rangeOn(side, changes[index]);
                if (row < Math.min(start, starts.length - 1)) { break; }
                if (row < start + count && count) {
                    mark.className = side === before ? 'removed' : 'added';
                    break;
                }
                if (side === after && otherCount > count && row === Math.min(start + count, starts.length - 1)) {
                    mark.classList.add(start + count >= starts.length ? 'deletion-below' : 'deletion-above');
                }
                index++;
            }
            fragment.appendChild(mark);
        }
        marks.replaceChildren(fragment);
    }

    function layout() {
        if (surface.hidden) { return; }
        for (const side of [before, after]) {
            side.mirror.style.width = side.input.clientWidth + 'px';
        }
        paint(after);
        if (split) { align(after); }
    }
    new ResizeObserver(layout).observe(current);

    function update(baseline, meta, style, wrap) {
        split = style === 'split';
        original.parentElement.hidden = !split;
        if (original.value !== baseline || !before.lineHeight || (original.wrap === 'soft') !== wrap) {
            original.value = baseline;
            setLines(before, wrap);
        }
        changes = readChanges(meta);
        setLines(after, wrap);
        surface.style.setProperty('--digits', Math.max(2, String(Math.max(before.starts.length, after.starts.length)).length));
        layout();
    }

    function focus({ line, start = 0, end = start, top, left = 0 }) {
        const row = Math.min(line - 1, after.starts.length - 1);
        const offset = after.starts[row];
        const limit = after.starts[row + 1] === undefined ? current.value.length : after.starts[row + 1] - 1;
        current.setSelectionRange(Math.min(limit, offset + start), Math.min(limit, offset + end));
        current.focus({ preventScroll: true });
        const y = top === undefined ? current.clientHeight / 3 : top - current.getBoundingClientRect().top;
        current.scrollTop = rowTop(after, row) + after.top - Math.max(0, Math.min(y, current.clientHeight - after.lineHeight));
        current.scrollLeft = left;
        layout();
    }

    function position() {
        if (surface.hidden || !current.clientHeight) { return; }
        const offset = current.selectionStart;
        let row = firstRow(after);
        while (row + 1 < after.starts.length && after.starts[row + 1] <= offset) {
            if (rowTop(after, row) > current.scrollTop + current.clientHeight) { return; }
            row++;
        }
        const y = rowTop(after, row) + after.top - current.scrollTop;
        if (offset < after.starts[row] || y < 0 || y >= current.clientHeight) { return; }
        return { line: row + 1, top: current.getBoundingClientRect().top + y, left: current.scrollLeft };
    }

    function reset() {
        changes = [];
        for (const side of [before, after]) {
            side.input.value = '';
            side.mirror.textContent = '';
            side.marks.replaceChildren();
            side.starts = [0];
        }
    }

    return { update, focus, position, reset };
};
