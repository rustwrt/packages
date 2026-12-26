/*
 * Render the production LuCI status view with real browser layout and mocked
 * LuCI/RPC. No router or network calls. Run: node tests/warp/test_status_ui_browser.cjs
 * Set CHROMIUM_PATH if using a separately installed Chromium executable.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const repo = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(repo, 'luci/luci-app-warp/files/www/luci-static/resources/view/status/warp.js'), 'utf8');
const po = fs.readFileSync(path.join(repo, 'luci/luci-i18n-warp-vi/po/vi/warp.po'), 'utf8');
const translations = Object.fromEntries([...po.matchAll(/msgctxt "luci-app-warp"\nmsgid (".*")\nmsgstr (".*")/g)].map(m => [JSON.parse(m[1]), JSON.parse(m[2])]));

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e));
        // Use two contrasting fixtures, including a theme providing its own
        // border variable and one without it. Actual router theme not assumed.
        await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>
            * { box-sizing: border-box; } body { font: 16px/1.5 Arial,sans-serif; margin: 0; padding: 12px; background: #fff; color: #202124; }
            body.dark { background: #101417; color: #ebedef; --border-color-medium: #474e56; }
            .cbi-section { border-radius: 8px; background: #fafafa; padding: 12px; }
            .dark .cbi-section { background: #171b1e; }
            .modal { margin: 16px auto; max-width: calc(100% - 16px); width: fit-content; background: inherit; color: inherit; padding: 12px; border: 1px solid currentColor; }
            button { font: inherit; color: inherit; padding: 8px 12px; background: transparent; border: 1px solid currentColor; }
            </style><main></main>`);
        await page.evaluate(({ source, translations }) => {
            const E = (tag, attrs = {}, children = []) => {
                const el = document.createElement(tag);
                for (const [key, val] of Object.entries(attrs || {})) {
                    if (val == null) continue;
                    if (typeof val === 'function') el.addEventListener(key, val);
                    else el.setAttribute(key, val);
                }
                const append = child => {
                    if (Array.isArray(child)) child.forEach(append);
                    else if (child != null) el.append(child instanceof Node ? child : String(child));
                };
                append(children);
                return el;
            };
            const profile = { ref: '12345678-abcd-4321-abcd-123456789abc', profile_name: 'Thiết bị có tên rất dài '.repeat(4), model: 'OpenWrt', used_by: [] };
            window.statusData = { interfaces: [
                { interface:'WARP', state:'up', up:true, latest_handshake:Math.floor(Date.now()/1000)-5, internet_ipv4:true, account_type:'free', warp_mode:'on', endpoint:'162.159.192.2:2408', underlay_interface:'default', transport_device:'eth1', ipv6:'2606:4700:110:8b9d:871b:5294:6ae6:97af'},
                { interface:'warp-' + 'long'.repeat(20), state:'down', up:false, pending:false, error_code:'ERROR_' + 'LONG'.repeat(35) }
            ] };
            window.profilesData = { hostname:'router', profiles:[profile], default_model:'OpenWrt' };
            const view = { extend: v => v };
            const rpc = { declare: ({method}) => () => Promise.resolve(method === 'status_all' ? window.statusData : method === 'profile_list' ? window.profilesData : {}) };
            const poll = { add: fn => { window.refresh = fn; } };
            const ui = {
                tabs: { initTabGroup: panes => {
                    window.panes = panes;
                    window.activate = index => panes.forEach((pane, n) => {
                        pane.setAttribute('data-tab-active', n === index ? 'true' : 'false');
                        pane.hidden = n !== index;
                    });
                    window.activate(0);
                } },
                showModal: (title, nodes) => { const modal = E('div', { class:'modal' }, [E('h2',{},title), nodes]); document.body.append(modal); },
                hideModal: () => document.querySelector('.modal')?.remove(),
                addNotification: () => {}
            };
            const L = { hasViewPermission: () => true };
            const _ = (s, ctx) => ctx === 'luci-app-warp' ? translations[s] || s : s;
            const result = new Function('view','rpc','poll','ui','E','L','_',source)(view,rpc,poll,ui,E,L,_);
            document.querySelector('main').append(result.render([window.statusData, window.profilesData]));
        }, { source, translations });

        for (const width of [320, 360, 412, 768, 1024]) {
            await page.setViewportSize({ width, height: 900 });
            for (const dark of [false, true]) {
                await page.evaluate(async dark => {
                    document.body.classList.toggle('dark', dark);
                    window.activate(0);
                    await window.refresh(); // actual polling rebuild path after theme change
                }, dark);
                const info = await page.evaluate(() => {
                    const header = document.querySelector('.warp-status-header');
                    const dot = header.firstElementChild.firstElementChild;
                    const card = header.closest('.warp-status-card');
                    return {
                        bg:getComputedStyle(header).backgroundColor,
                        color:getComputedStyle(header).color,
                        bodyColor:getComputedStyle(document.body).color,
                        border:getComputedStyle(card).borderTopColor,
                        dotWidth:dot.getBoundingClientRect().width,
                        overflow:document.documentElement.scrollWidth > innerWidth,
                        cardOverflows:[...document.querySelectorAll('.warp-status-card')].some(c => c.scrollWidth > c.clientWidth + 1),
                        text:document.querySelector('main').innerText
                    };
                });
                assert.equal(info.bg, 'rgba(0, 0, 0, 0)', `background ${width}/${dark}`);
                assert.equal(info.color, info.bodyColor);
                assert.equal(info.border, dark ? 'rgb(71, 78, 86)' : 'rgba(128, 128, 128, 0.35)');
                assert.equal(info.dotWidth, 11);
                assert.equal(info.overflow, false, `page overflow ${width}/${dark}`);
                assert.equal(info.cardOverflows, false, `card overflow ${width}/${dark}`);
                for (const label of ['Gói tài khoản','Chế độ kết nối','Miễn phí','Đã xác minh kết nối Internet gần đây'])
                    assert.ok(info.text.includes(label), label);
                await page.evaluate(() => window.activate(1));
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                for (const action of ['Edit model', 'Import profile', 'Back up all', 'Back up', 'Delete']) {
                    await page.getByRole('button', { name: translations[action], exact:true }).click();
                    assert.equal(await page.locator('.modal').count(), 1);
                    assert.equal(await page.evaluate(() => {
                        const modal = document.querySelector('.modal');
                        return modal.scrollWidth > modal.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth;
                    }), false, `${action} modal overflow ${width}/${dark}`);
                    await page.getByRole('button', { name: translations.Cancel, exact:true }).click();
                    assert.equal(await page.locator('.modal').count(), 0);
                }
            }
        }
        assert.deepEqual(errors, []);
        console.log('PASS: 10 light/dark × viewport checks, poll redraw, translated status, long labels/values, profiles & 50 modal open/cancel checks.');
    } finally {
        await browser.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
