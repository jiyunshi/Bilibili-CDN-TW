// 測試：拖動後提早喚醒下載排程（SeekKick）、記憶體額度內提高前方緩衝上限（BufferBoost）（v1.5.1）
// 用法：node tests/seek-boost.test-case.js [要測的 .user.js]
const load = require('./harness')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m) }
const file = process.argv[2] || require('path').join(__dirname, '..', 'bilibili-cdn-tw.user.js')

// 假的播放器核心：記錄呼叫，可觸發 quotaExceeded
const mkCore = (stable, topQ = stable) => {
    const handlers = {}
    const dash = {
        getBufferTimeAtTopQuality: () => topQ, setBufferTimeAtTopQuality: v => { topQ = v },
        getBufferTimeAtTopQualityLongForm: () => topQ, setBufferTimeAtTopQualityLongForm: v => {},
        on: (ev, fn) => { handlers[ev] = fn },
    }
    const core = {
        getStableBufferTime: () => stable, setStableBufferTime: v => { stable = v; core.sets.push(v) }, getCorePlayer: () => dash, sets: [],
        fire: ev => handlers[ev] && handlers[ev](), top: () => topQ,
    }
    return core
}

;(async () => {
    const { T, ctx } = load(file, 'new', { exports: `globalThis.__T = { target: computeBufferBoostTarget, boost: BufferBoost, kick: SeekKick,
        setBps: b => { currentStreamBitsPerSec = b } }` })
    await sleep(50)
    ctx.Event = class { constructor(type) { this.type = type; this.isTrusted = false } }

    // ── 緩衝上限計算 ──
    ok(T.target(12.18e6) === 45, '4K（12.18 Mbps）→ 45 秒：比播放器的 70 少，不會調（' + T.target(12.18e6) + '）')
    ok(T.target(6e6) === 110, '1080P 高碼率（6 Mbps）→ 110 秒（' + T.target(6e6) + '）')
    ok(T.target(2e6) === 180, '低碼率（2 Mbps）→ 上限 180 秒（' + T.target(2e6) + '）')
    ok(T.target(0) === 0, '不知道碼率 → 0（不調）')
    const mb = (sec, mbps) => (sec + 20) * mbps / 8 * 1.2
    ok(mb(T.target(6e6), 6) <= 120 && mb(T.target(4e6), 4) <= 120, '前方 + 後方 20 秒的用量都在 120MB（額度 150MB 的 80%）以內')

    // ── 調整時機 ──
    let core = mkCore(40)
    ctx.player = { __core: () => core }
    T.setBps(4e6)
    T.boost.tick()
    ok(core.sets.length === 0, '播放器還在前兩段（40 秒）→ 不動，讓它照原本的節奏起播')
    core = mkCore(70)
    T.boost.tick()
    ok(core.sets[0] === 180 && core.top() === 180, '播放器到最後一段（70 秒）→ 調到 180 秒，最高畫質用的上限一併調（' + core.sets + ' / ' + core.top() + '）')
    T.boost.tick()
    ok(core.sets.length === 1, '已經調過 → 不重複設定')
    T.setBps(12.18e6)
    T.boost.tick()
    ok(core.sets[1] === 70 && core.top() === 70, '調高到 180 後切到 4K → 降回播放器自己的 70 秒，不等撞額度（' + core.sets + '）')
    T.boost.tick()
    ok(core.sets.length === 2, '降回後不再反覆設定')
    T.setBps(4e6)
    T.boost.tick()
    ok(core.sets[2] === 180, '再切回 1080P → 重新調高（' + core.sets + '）')
    core.setStableBufferTime(20); core.sets.pop()           // 播放器切畫質時自己重設成 20
    T.setBps(12.18e6)
    T.boost.tick()
    ok(core.sets.length === 3 && T.boost.status().applied === 0, '播放器自己重設過 → 不干預（也不會把 20 拉回 70）')
    ok(T.boost.status().restores === 1, '統計：降回 1 次')

    core = mkCore(70)
    T.setBps(12.18e6)
    T.boost.tick()
    ok(core.sets.length === 0, '4K 碼率 → 算出來比 70 少，不動')
    T.setBps(4e6)
    core.fire('quotaExceeded')
    T.boost.tick()
    const st = T.boost.status()
    ok(core.sets.length === 0 && /QuotaExceeded/.test(st.disabled), '撞到記憶體額度 → 本頁停用（' + st.disabled + '）')

    // ── 拖動後喚醒 ──
    const mkVideo = () => { const v = { seeking: true, events: [], dispatchEvent(e) { v.events.push(e) } }; return v }
    let v = mkVideo()
    T.kick.onSeeking(v, { isTrusted: true })
    await sleep(160)
    ok(v.events.length === 1 && v.events[0].type === 'seeking', '100ms 內沒有任何片段請求（輸掉競態）→ 補發一次 seeking')

    v = mkVideo()
    T.kick.onSeeking(v, { isTrusted: true })
    await sleep(30); T.kick.noteSegmentSend()
    await sleep(130)
    ok(v.events.length === 0, '30ms 時已經發出請求（贏得競態）→ 不補發（避免中止剛發出的請求）')

    v = mkVideo(); v.seeking = false
    T.kick.onSeeking(v, { isTrusted: true })
    await sleep(160)
    ok(v.events.length === 0, '拖到已緩衝的位置（seeking 已結束）→ 不補發')

    v = mkVideo()
    T.kick.onSeeking(v, { isTrusted: false })
    await sleep(160)
    ok(v.events.length === 0, '自己補發的事件（isTrusted=false）→ 不會再觸發一輪')

    const v1 = mkVideo(), v2 = mkVideo()
    T.kick.onSeeking(v1, { isTrusted: true })
    await sleep(50)
    T.kick.onSeeking(v2, { isTrusted: true })
    await sleep(160)
    ok(v1.events.length === 0 && v2.events.length === 1, '連續拖兩次 → 只處理最後一次')

    const s = T.kick.stats()
    ok(s.seeks === 5 && s.kicks === 2 && s.skippedSent === 1 && s.skippedSettled === 1, '統計：拖動 5、喚醒 2、已發出 1、已緩衝 1（' + JSON.stringify({ seeks: s.seeks, kicks: s.kicks, sent: s.skippedSent, settled: s.skippedSettled }) + '）')

    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
})()
