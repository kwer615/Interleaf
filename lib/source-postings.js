// A floor has at most one chain head for a given pair. High-frequency
// pairs occupy a small column, indexed by the real floor number. Rare or
// widely separated occurrences stay sparse. No floor renumbering is needed
// on branch changes, and switching storage never changes a search result.
class Column {
    constructor(length) {
        this.offsets = new Uint16Array(length);
        this.size = 0;
    }
    has(floor) {
        return !!this.offsets[floor];
    }
    get(floor) {
        const value = this.offsets[floor];
        return value ? value - 1 : undefined;
    }
    set(floor, end) {
        if (!this.offsets[floor]) this.size++;
        this.offsets[floor] = end + 1; // 0 is absent, 1 is present without an aligned offset.
    }
    delete(floor) {
        if (!this.has(floor)) return false;
        this.offsets[floor] = 0;
        this.size--;
        return true;
    }
    *keys() {
        for (let i = 0; i < this.offsets.length; i++) if (this.offsets[i]) yield i;
    }
    *[Symbol.iterator]() {
        for (let i = 0; i < this.offsets.length; i++) {
            const value = this.offsets[i];
            if (value) yield [i, value - 1];
        }
    }
}

export function post(index, key, floor, end) {
    let rows = index.get(key);
    if (!rows) index.set(key, rows = new Map());
    if (rows instanceof Column) {
        if (end >= 65535 || floor >= rows.offsets.length && floor >= rows.size * 8) {
            index.set(key, rows = new Map(rows));
        } else if (floor >= rows.offsets.length) {
            const next = new Uint16Array(Math.max(floor + 1, rows.offsets.length * 2));
            next.set(rows.offsets);
            rows.offsets = next;
        }
    } else if (rows.size >= 32 && !(rows.size & (rows.size - 1)) && floor < rows.size * 8 && end < 65535) {
        // Check density only at powers of two. A sparse outlier may be
        // above this floor, e.g. when restoring an earlier reply.
        const column = new Column(Math.max(floor + 1, rows.size * 4));
        for (const [at, head] of rows) {
            if (at >= column.offsets.length || head >= 65535) {
                rows.set(floor, end);
                return;
            }
            column.set(at, head);
        }
        index.set(key, rows = column);
    }
    rows.set(floor, end);
}
