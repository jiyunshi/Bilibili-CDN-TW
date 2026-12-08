// 測試：累計播放品質（RescueStats）、日夜對照（TimeBuckets）、緩衝修剪分類（classifyBufferDrop）（v1.5.0）
// 用法：node tests/quality-stats.test-case.js [要測的 .user.js]
const load = require('./harness')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m) }
const file = process.argv[2] || require('path').join(__dirname, '..', 'bilibili-cdn-tw.user.js')
const BOS = 'upos-sz-mirrorbos.bilivideo.com'

;(async () => {
    const { T, store: S } = load(file, 'new', { exports: `globalThis.__T = { rs: RescueStats, tb: TimeBuckets, cls: classifyBufferDrop,
        peak: isPeakHour, fmt: formatRescueStats, rec: recordCdnThroughput }` })
    await sleep(50)

    // 緩衝修剪分類
    ok(T.cls(80, 45, 10) === 'partial', '80s → 45s、目前在 10s（前方 35 秒）→ 部分修剪，不開保護期')
    ok(T.cls(80, 12, 10) === 'rebuild', '80s → 12s、目前在 10s（前方 2 秒）→ 重建，照舊開保護期')
    ok(T.cls(80, 0, 10) === 'rebuild', '緩衝歸零 → 重建')
    ok(T.cls(80, 79.5, 10) === 'none', '只往回 0.5 秒 → 不算（誤差）')
    ok(T.cls(0, 5, 0) === 'none', '還沒有基準 → 不算')

    ok(T.peak(new Date(2026, 0, 1, 19, 0)) === true && T.peak(new Date(2026, 0, 1, 23, 59)) === true
        && T.peak(new Date(2026, 0, 1, 18, 59)) === false && T.peak(new Date(2026, 0, 1, 0, 30)) === false, '晚間尖峰 = 19:00～23:59')

    // 累計統計：合併寫回，不覆寫別的分頁的數字
    T.rs.bump('hedges'); T.rs.bump('watchOff', 1.5); T.rs.bump('stallOff', 0)
    ok(T.rs.get().hedges === 1, '還沒寫回前讀得到記憶體裡的增量')
    T.rs.flush()
    let saved = JSON.parse(S.rescueStats_v1)
    ok(saved.hedges === 1 && saved.watchOff === 1.5 && saved.since > 0 && !('stallOff' in saved), '寫回：累加值與起算時間（0 不寫）')
    saved.hedges = 6; S.rescueStats_v1 = JSON.stringify(saved)   // 別的分頁在這期間寫了 5 次
    T.rs.bump('hedges'); T.rs.flush()
    ok(JSON.parse(S.rescueStats_v1).hedges === 7, '多分頁：讀回、加上增量、寫回（6 + 1 = 7，不是覆寫成 2）')
    T.rs.bump('watchPeak', 3600); T.rs.bump('stallPeak', 30); T.rs.bump('stallEvents', 2)
    const lines = T.fmt()
    ok(lines.some(l => l.includes('卡頓 2 次')) && lines.some(l => l.includes('晚間 30.0 秒／小時')), '報告：次數與每小時卡頓秒數（' + lines[1] + '）')

    // 日夜對照
    const slot = T.peak() ? 'peak' : 'off'
    T.tb.note(BOS, 10); T.tb.note(BOS, 20); T.tb.note(BOS, 30)
    let row = T.tb.summary().find(r => r.host === BOS)
    ok(row && row[slot].n === 3 && row[slot].mbps === 20, '目前時段：3 筆、平均 20 Mbps（寫回前就讀得到）')
    T.tb.flush()
    const stored = JSON.parse(S.cdnTimeBuckets_v1)
    const net = Object.keys(stored)[0]
    ok(stored[net][BOS] && stored[net][BOS].at > 0, '寫回儲存（依網路分開，這裡是 ' + net + '）')
    for (let i = 0; i < 250; i++) T.tb.note(BOS, 10)
    T.tb.flush()
    row = T.tb.summary().find(r => r.host === BOS)
    ok(row[slot].n <= 200, '樣本數有上限（超過就減半，讓舊資料淡出）：' + row[slot].n)

    // 只有通過最小門檻的實測樣本才進日夜對照
    const PROBE = 'upos-sz-mirrorali02.bilivideo.com'
    T.rec(PROBE, 1024, 2)               // 1KB、2ms：噴發假象，不算
    ok(!T.tb.summary().find(r => r.host === PROBE), '太小的傳輸不進日夜對照（跟 ewmaMbps 同一個標準）')
    T.rec(PROBE, 1024 * 1024, 500)      // 1MB、0.5 秒：約 16.8 Mbps
    row = T.tb.summary().find(r => r.host === PROBE)
    ok(row && row[slot].n === 1 && Math.abs(row[slot].mbps - 16.8) < 0.1, '有效樣本進日夜對照：' + (row && row[slot].mbps) + ' Mbps')

    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
})()
