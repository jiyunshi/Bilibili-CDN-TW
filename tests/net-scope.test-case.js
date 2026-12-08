// 測試：節點紀錄依網路分開保存（v1.5.0，NetScope）
// 背景：帶筆電換網路、開熱點或 VPN 後，舊網路量到的「哪個節點最快」會被拿來用，要很久才被新樣本修正。
// 用法：node tests/net-scope.test-case.js [要測的 .user.js]
const load = require('./harness')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m) }
const file = process.argv[2] || require('path').join(__dirname, '..', 'bilibili-cdn-tw.user.js')
const ALIOV = 'upos-sz-mirroraliov.bilivideo.com', BOS = 'upos-sz-mirrorbos.bilivideo.com', COS = 'upos-sz-mirrorcos.bilivideo.com'
const rec = (mbps) => ({ ewmaMbps: mbps, varMbps: 0, samples: 5, bytes: 1, failures: 0, successes: 5, lastSeen: Date.now() })
const KEY1 = '886|新北市|isp-one', KEY2 = '886|新北市|isp-two'
const zoneOf = (isp) => ({ code: 0, data: { country_code: 886, province: '新北市', isp, addr: '不該被存下來' } })

;(async () => {
    let zone = zoneOf('isp-one')
    let zoneCalls = 0
    const fetchImpl = (url) => {
        if (String(url).indexOf('/x/web-interface/zone') !== -1) { zoneCalls++; return Promise.resolve({ json: () => Promise.resolve(zone) }) }
        return new Promise(() => {})
    }
    // throughputSchema：沒有的話腳本會當成舊版資料，把速度清成 0（見 throughputSchemaStale）
    const store = { cdnHealth_v1: JSON.stringify({ [ALIOV]: rec(80) }), netKey_v1: KEY1, throughputSchema: 2 }
    const { T, store: S } = load(file, 'new', { store, fetchImpl, exports: `globalThis.__T = { net: NetScope, health: cdnHealth }` })
    await sleep(50)
    ok(zoneCalls === 1, '開啟頁面時會確認一次網路')
    ok(T.health[ALIOV] && T.health[ALIOV].ewmaMbps === 80, '同一個網路 → 紀錄照舊')

    zone = zoneOf('isp-two')
    let r = await T.net.check('測試')
    ok(r === 'switched', '換了 ISP → 判定換網路（' + r + '）')
    ok(Object.keys(T.health).length === 0, '新網路沒有紀錄 → 從空白開始重新學（不沿用舊網路的 80 Mbps）')
    ok(S.netKey_v1 === KEY2, '共用的網路標記改成新網路')
    const arch = JSON.parse(S.cdnHealthByNet_v1)
    ok(arch[KEY1] && arch[KEY1].health[ALIOV], '舊網路的紀錄封存在舊網路名下')
    ok(!JSON.stringify(S).includes('不該被存下來'), 'zone 回傳的 IP（addr）沒有被存下來')

    // 新網路上量到 bos，存檔後切回舊網路
    S.cdnHealth_v1 = JSON.stringify({ [BOS]: rec(30) })
    zone = zoneOf('isp-one')
    r = await T.net.check('測試')
    ok(r === 'switched' && T.health[ALIOV] && T.health[ALIOV].ewmaMbps === 80 && !T.health[BOS], '切回舊網路 → 還原舊網路的紀錄（' + Object.keys(T.health).map(h => h.split('.')[0]) + '）')
    ok(JSON.parse(S.cdnHealthByNet_v1)[KEY2].health[BOS], '剛才那個網路的紀錄也封存起來')

    // 別的分頁已經切到 KEY2：本分頁不准把記憶體裡的 KEY1 資料寫回去，並且會去同步
    S.netKey_v1 = KEY2
    S.cdnHealth_v1 = JSON.stringify({ [COS]: rec(12) })
    ok(T.net.canSave() === false, '共用紀錄已屬於別的網路 → 本分頁不寫回')
    zone = zoneOf('isp-two')
    r = await T.net.check('測試')
    ok(r === 'synced' && T.health[COS] && !T.health[ALIOV], '同步其他分頁已切換的網路 → 讀進共用紀錄（' + r + '）')
    ok(T.net.canSave() === true, '同步後恢復寫回')

    zone = { code: -412, data: null }
    const before = JSON.stringify(T.health)
    r = await T.net.check('測試')
    ok(r === 'unknown' && JSON.stringify(T.health) === before, 'zone 失敗（風控等） → 什麼都不動')

    const id = T.net.id()
    ok(/^[0-9a-f]{6}$/.test(id) && !T.net.status().id.includes('isp'), '診斷只顯示 6 碼雜湊（' + id + '），不顯示 ISP／地區')

    // 第一次使用（沒有網路標記）：現有紀錄視為就是這個網路的
    const s2 = { cdnHealth_v1: JSON.stringify({ [ALIOV]: rec(50) }), throughputSchema: 2 }
    zone = zoneOf('isp-one')
    const B = load(file, 'new', { store: s2, fetchImpl, exports: `globalThis.__T = { net: NetScope, health: cdnHealth }` })
    await sleep(50)
    ok(B.store.netKey_v1 === KEY1 && B.T.health[ALIOV], '第一次記錄網路 → 保留現有紀錄、記下網路標記')

    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
})()
