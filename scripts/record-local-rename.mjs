// Local deployment only. Use the two settings snapshots from the verified
// installer, never a card-supplied path or an inferred version sequence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const [, , account, before, installed, from, to] = process.argv;
assert(account && before && installed && from && to, '需要酒馆账号目录、改名前设置、安装后设置、旧卡文件名、新卡文件名');
const root = resolve(account);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const aliases = file => json(file).extension_settings.st_story_core.storageAliases;
const prev = aliases(before), next = aliases(installed);
for (const file of [from, to]) {
    assert.equal(file, basename(file));
    assert(file.endsWith('.png'));
}
const world = to.slice(0, -4);
assert(!fs.existsSync(join(root, 'characters', from)));
assert(fs.statSync(join(root, 'characters', to)).size > 0);
assert(fs.statSync(join(root, 'worlds', world + '.json')).size > 0);
const origin = prev[from];
assert(typeof origin === 'string' && origin && next[to] === origin);
assert(!Object.hasOwn(prev, to) && !Object.hasOwn(next, from));
const records = join(root, 'extensions', 'interleaf-renames.json');
const entries = fs.existsSync(records) ? json(records) : [];
assert(Array.isArray(entries));
const matches = entries.filter(r => r.from === from && r.to === to);
const change = {from, to, origin, world};
if (matches.length) {
    assert.deepEqual(matches, [change]);
} else {
    // Keep a direct route for older open tabs, but only along recorded moves.
    const earlier = entries.filter(r => r.to === from && r.origin === origin);
    const moves = [change, ...earlier.map(r => ({...change, from:r.from}))];
    const file = records + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(file, JSON.stringify([...entries, ...moves], null, 2) + '\n', {flag:'wx',mode:0o600});
    fs.renameSync(file, records);
}
assert.deepEqual(json(records).find(r=>r.from === from && r.to === to), change);
console.log('已核对本机改名记录。');
