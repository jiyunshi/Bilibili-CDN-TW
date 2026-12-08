// 測試：分流下載實驗（v1.5.0，BiliCDN.splitTest()）的量測邏輯
// 模擬兩個節點都是每毫秒 4000 位元組（約 32 Mbps、各自獨立）：兩節點各下載一半，應該快約 2 倍。
// 用法：node tests/split-test.test-case.js [要測的 .user.js]
const load = require('./harness')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m) }
const file = process.argv[2] || require('path').join(__dirname, '..', 'bilibili-cdn-tw.user.js')
const SAMPLE = 'https://upos-sz-mirroraliov.bilivideo.com/upgcxcode/12/34/56789/56789-1-100026.m4s?deadline=9999999999&upsig=x'
const TOTAL = 50 * 1024 * 1024
const BYTES_PER_MS = 4000

;(async () => {
    const hosts = []
    const fetchImpl = (url, init) => {
        const u = new URL(String(url))
        if (!u.hostname.endsWith('.bilivideo.com')) return new Promise(() => {})
        const m = /bytes=(\d+)-(\d+)/.exec((init && init.headers && init.headers.Range) || '')
        const len = m ? (+m[2] - +m[1] + 1) : 1
        // 只記影片片段的請求；腳本啟動時對各節點的延遲探測（/crossdomain.xml）不算
        if (u.pathname.indexOf('/upgcxcode/') !== -1) hosts.push(u.hostname)
        let sent = false
        return Promise.resolve({
            status: 206, ok: true,
            headers: { get: k => (k.toLowerCase() === 'content-range' ? 'bytes ' + (m ? m[1] + '-' + m[2] : '0-0') + '/' + TOTAL : null) },
            body: { getReader: () => ({ read: () => sent ? Promise.resolve({ done: true })
                : new Promise(r => setTimeout(() => { sent = true; r({ done: false, value: { length: len } }) }, len / BYTES_PER_MS)) }) },
        })
    }
    const { T } = load(file, 'new', { fetchImpl, exports: `globalThis.__T = { run: runSplitTest, setSample: u => { lastSampleSegmentUrl = u }, health: cdnHealth }` })
    await sleep(50)

    let r = await T.run()
    ok(r.error && r.error.includes('樣本'), '還沒有片段樣本 → 回報原因，不送任何請求：' + r.error)

    T.setSample(SAMPLE)
    const samplesBefore = JSON.stringify(T.health)
    r = await T.run()
    console.log('  ' + JSON.stringify({ hosts: r.hosts, single: r.singleMbps, split: r.splitMbps, speedup: r.speedup }))
    ok(!r.error && r.valid === 3, '3 輪都有效')
    ok(r.hosts[0] !== r.hosts[1], '兩個不同節點：' + r.hosts.join(' + '))
    ok(r.speedup > 1.6 && r.speedup < 2.4, '兩個獨立節點各下載一半 → 約快 2 倍（' + r.speedup + '）')
    ok(r.rounds.every(x => !x.sameOffset), '知道檔案大小後，每輪單節點與分流量的是不同位置（避免 CDN 快取偏差）')
    ok(JSON.stringify(T.health) === samplesBefore, '純量測：不寫入任何節點紀錄、不影響選路')
    const nonAkamai = hosts.every(h => !h.endsWith('.akamaized.net'))
    ok(nonAkamai && new Set(hosts).size === 2, '只用兩個白名單節點（共 ' + hosts.length + ' 個請求）')

    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
})()
