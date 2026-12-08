// 測試：省頻寬模式（PreferredVideoCodec = 'hevc'）在能硬解的編碼裡挑碼率最低的（v1.5.0）
// 背景：舊版寫死 HEVC > AVC > AV1，但同畫質 B 站的 AV1 常常更小；這個模式的目的本來就是省頻寬。
// 用法：node tests/codec-bandwidth.test-case.js [要測的 .user.js]
const load = require('./harness')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m) }
const file = process.argv[2] || require('path').join(__dirname, '..', 'bilibili-cdn-tw.user.js')

;(async () => {
    const { T } = load(file, 'new', { exports: `globalThis.__T = { norm: normalizeDashCodecPreference, caps: codecCapability,
        setPref: v => { PreferredVideoCodec = v } }` })
    await sleep(100)
    const mk = (avcBw, hevcBw, av1Bw, height) => ({ video: [
        { id: 80, codecid: 7,  codecs: 'avc1.640032',      bandwidth: avcBw,  height },
        { id: 80, codecid: 12, codecs: 'hev1.1.6.L120.90', bandwidth: hevcBw, height },
        { id: 80, codecid: 13, codecs: 'av01.0.08M.08',    bandwidth: av1Bw,  height },
    ] })
    const order = d => d.video.map(v => ({ 7: 'avc', 12: 'hevc', 13: 'av1' })[v.codecid]).join(' > ')
    const hw = (kind, h, pe) => T.caps.set(kind + '-' + h, { supported: true, smooth: true, powerEfficient: pe })

    hw('hevc', 1080, true); hw('av1', 1080, true)
    let d = mk(3e6, 1.5e6, 1.0e6, 1080); T.norm(d)
    ok(order(d) === 'av1 > hevc > avc', '全部可硬解 → 碼率最低的 AV1 排第一：' + order(d))

    T.caps.delete('av1-1080')
    d = mk(3e6, 1.5e6, 1.0e6, 1080); T.norm(d)
    ok(order(d) === 'hevc > avc > av1', 'AV1 沒有探測結果 → 保守當軟解，排到可硬解的後面：' + order(d))

    hw('av1', 1080, false)
    d = mk(3e6, 1.5e6, 1.0e6, 1080); T.norm(d)
    ok(order(d) === 'hevc > avc > av1', 'AV1 回報非硬解 → 不選它：' + order(d))

    hw('av1', 1080, true)
    d = mk(3e6, 1.5e6, 1.46e6, 1080); T.norm(d)
    ok(order(d) === 'hevc > av1 > avc', '碼率差不到 5% → 維持原本的編碼順序（HEVC 優先）：' + order(d))

    hw('hevc', 2160, false); hw('av1', 2160, true)
    d = mk(30e6, 15e6, 12e6, 2160); T.norm(d)
    ok(order(d) === 'av1 > avc > hevc', '4K HEVC 不能硬解 → 排最後；AV1 可硬解且最小 → 第一：' + order(d))

    T.caps.delete('hevc-1080')
    d = mk(3e6, 1.5e6, 2.0e6, 1080); T.norm(d)
    ok(order(d) === 'hevc > av1 > avc', 'HEVC 沒有探測結果 → 照舊樂觀當硬解：' + order(d))

    T.setPref('avc')
    d = mk(3e6, 1.5e6, 1.0e6, 1080); T.norm(d)
    ok(order(d) === 'avc > hevc > av1', "'avc' 模式不受影響：" + order(d))

    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
})()
