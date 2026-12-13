const {readFileSync} = require('node:fs');
const assert = require('node:assert/strict');
const {resolve} = require('node:path');
const {JSDOM} = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://router.test/ui/core/dashboard', runScripts: 'outside-only', pretendToBeVisual: true
});
const {window} = dom;
const {document} = window;
window.$ = window.jQuery = require('jquery')(window);
const widgetDirectory = resolve(__dirname, '../root/usr/local/opnsense/www/js/widgets');
const source = readFileSync(resolve(widgetDirectory, 'CellularBackup.js'), 'utf8')
    .replace('export default class CellularBackup', 'class CellularBackup');
window.eval(`class BaseWidget {
    constructor(config) { this.config = config; this.cachedData = {}; }
    onWidgetClose() {} onVisibilityChanged() {}
    dataChanged(id, data) {
        const changed = JSON.stringify(this.cachedData[id]) !== JSON.stringify(data);
        this.cachedData[id] = data;
        return changed;
    }
}\n`
    + source + '\nwindow.Widget = CellularBackup;');

const now = 1797197000;
let clock = now;
window.Date.now = () => clock * 1000;
const healthy = {
    ok: true, sampledAt: now, network: 'Example Mobile', plmn: '23430', registration: 'registered', sim: 'ready', wan: 'standby',
    radioTechnology: '5G',
    modem: {manufacturer: 'Quectel', model: 'RM502Q-AE', firmware: 'RM502QAEAAR13A04M4G_01.200.01.200',
        usbMode: 'ECM', atPort: '/dev/cuaU7.3'},
    link: {interface: 'ppp7', transport: 'PPP over USB serial', dataPort: '/dev/cuaU7.2', apn: 'internet.example',
        state: 'standby', sampledAt: now, defaultFamilies: []},
    cells: [
        {radio: 'LTE B3', role: 'serving', rsrp: -99, rsrq: -11, sinr: 6, cellId: 3240453, pci: 110, channel: 1815, tac: 20591, downlinkMhz: 20},
        {radio: '5G NSA n78', role: 'serving', rsrp: -95, rsrq: -11, sinr: 19, pci: 959, channel: 646080, spacingKhz: 30}
    ],
    otherCarriers: [{band: 'n78', channel: 636768, pci: 544, state: 'idle'}],
    antennaRsrp: {LTE: [-99, -105, -140, null], NR5G: [-103, -94, -92, -102]}
};

const $ = window.$;
let gridUpdates = 0;
const widget = new window.Widget({callbacks: {updateGrid() { gridUpdates++; }}});
const query = selector => document.querySelector(selector);
let reply = {ok: false};
widget.ajaxCall = async () => reply;
const render = data => {
    reply = data;
    return widget.onWidgetTick();
};
const visible = selector => !query(selector).closest('[hidden]');

(async function () {
    document.body.append(widget.getMarkup()[0]);
    await widget.onMarkupRendered();
    await render({ok: false, refreshFailed: true});
    assert.equal(query('.cellular-notice').textContent, 'Modem read failed');
    assert.equal(query('.cellular-activity').getAttribute('aria-label'), 'Waiting to retry');
    assert.equal(query('.cellular-activity').textContent, '');
    assert.equal(visible('.cellular-overview'), false);
    await render(healthy);
    assert.equal(visible('.cellular-notice'), false);
    assert.equal(query('.cellular-overview').textContent.includes('via LTE B3'), false);
    assert.equal(query('.cellular-network-technology').textContent, '5G');
    assert.equal(query('.cellular-network').textContent.replace(/\s+/g, ' ').trim(), 'Example Mobile 5G');
    assert.equal(query('.cellular-network-technology').title, '5G non-standalone');
    assert.equal(query('.cellular-radio[data-radio=nr] .cellular-radio-link').textContent, 'via LTE B3');
    assert.equal(query('.cellular-plmn code').textContent, '23430');
    assert.equal(query('[data-modem-field=usbMode] code').textContent, 'ECM');
    assert.equal(query('[data-modem-field=dataLink] code').textContent, 'PPP over USB serial · ppp7');
    assert.equal(query('[data-modem-field=dataPort] code').textContent, '/dev/cuaU7.2');
    assert.equal(query('[data-modem-field=atPort] code').textContent, '/dev/cuaU7.3');
    assert.equal(query('[data-modem-field=apn] code').textContent, 'internet.example');
    assert.equal(query('.cellular-state').textContent, 'WAN standby');
    assert.equal(query('.cellular-radio .cellular-carrier-state').textContent, 'Anchor');
    assert.equal(query('.cellular-model').textContent, 'Quectel RM502Q-AE');
    assert.equal(visible('.cellular-cell-facts'), true); // Native <details> governs closed content.
    const card = query('.cellular-radio');
    const details = card.querySelector('details');
    details.open = true;
    assert.match(details.textContent, /0x317205/);
    const rsrpButton = card.querySelector('[aria-label="RSRP explanation"]');
    rsrpButton.focus();
    rsrpButton.click();
    assert.equal(rsrpButton.getAttribute('aria-expanded'), 'true');
    assert.equal(query('#cellular-radio-0-rsrp').hidden, false);

    clock = now + 25;
    await render({...healthy, sampledAt: clock,
        cells: [{...healthy.cells[0], rsrp: -95}, healthy.cells[1],
            {radio: '5G n78', role: 'secondary', carrierState: 'active', channel: 636768, pci: 544},
            {radio: 'LTE B7', role: 'secondary', carrierState: 'active', channel: 3350, pci: 200, rsrp: -90, rsrq: -11, sinr: 15}],
        otherCarriers: []});
    const cards = Array.from(document.querySelectorAll('.cellular-radio'));
    assert.equal(cards.length, 4);
    assert.equal(cards[0], card);
    assert.equal(details.open, true);
    assert.equal(document.activeElement, rsrpButton);
    assert.equal(query('#cellular-radio-0-rsrp').hidden, false);
    assert.equal(card.querySelector('[data-metric=rsrp] .cellular-metric-value').textContent, '−95');
    assert.equal(cards[2].querySelector('.cellular-no-signal').hidden, false);
    assert.equal(cards[3].querySelector('[data-metric=rsrp] .cellular-metric-value').textContent, '−90');
    const layout = [20, 20, 210, 210];
    cards.forEach((entry, index) => { entry.getBoundingClientRect = () => ({top: layout[index]}); });
    cards[1].querySelector('summary').click();
    assert.deepEqual(cards.map(entry => entry.querySelector('details').open), [true, true, false, false]);
    cards[0].querySelector('summary').click();
    assert.deepEqual(cards.map(entry => entry.querySelector('details').open), [false, false, false, false]);
    layout[1] = 120;
    cards[1].querySelector('summary').click();
    assert.deepEqual(cards.map(entry => entry.querySelector('details').open), [false, true, false, false]);
    rsrpButton.focus();

    rsrpButton.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
    assert.equal(query('#cellular-radio-0-rsrp').hidden, true);
    cards[3].querySelector('[aria-label="RSRP explanation"]').focus();
    clock += 60;
    await render({...healthy, sampledAt: clock});
    assert.equal(query('.cellular-summary'), document.activeElement);
    assert.equal(document.querySelectorAll('.cellular-radio').length, 2);
    assert.match(query('.cellular-extra').textContent, /Configured, idle/);

    await render({...healthy, sampledAt: clock, refreshFailed: true});
    assert.equal(query('#cellular-backup-status').dataset.freshness, 'stale');
    assert.match(query('.cellular-notice').textContent, /Showing last known reading.*Modem read failed/);
    await render({...healthy, sampledAt: clock});
    assert.equal(visible('.cellular-notice'), false);
    clock += 119;
    widget.updateFreshness();
    assert.equal(visible('.cellular-notice'), false);
    clock++;
    widget.updateFreshness();
    assert.match(query('.cellular-notice').textContent, /Modem updates overdue/);
    assert.match(query('.cellular-age').textContent, /2m 0s ago/);
    await render(null);
    assert.match(query('.cellular-notice').textContent, /Dashboard refresh failed/);
    await render({...healthy, sampledAt: clock});
    assert.equal(visible('.cellular-notice'), false);

    query('.cellular-antennas').open = true;
    const pathButton = query('[aria-label="DRX explanation"]');
    pathButton.focus();
    assert.match(query('#cellular-path-drx').textContent, /Diversity receive path/);
    assert.equal(query('#cellular-path-drx').hidden, false);
    assert.equal(query('tr[data-mode="LTE"] [data-path="RX3"]').textContent, '—');
    assert.equal(query('tr[data-mode="NR5G"] [data-path="RX2"]').textContent, '−92');

    query('.cellular-modem').open = true;
    document.execCommand = command => {
        assert.equal(command, 'copy');
        assert.equal(window.getSelection().toString(), healthy.modem.firmware);
        return true;
    };
    await widget.copyFirmware();
    assert.equal(query('.cellular-copy-feedback').textContent, 'Firmware copied');
    assert.equal(window.getSelection().toString(), '');
    document.execCommand = () => false;
    await widget.copyFirmware();
    assert.match(query('.cellular-copy-feedback').textContent, /Firmware selected/);
    assert.equal(window.getSelection().toString(), healthy.modem.firmware);

    await render({...healthy, sampledAt: ++clock, opnsenseVersion: '26.7.11p1',
        modem: {...healthy.modem, imei: '123456789012345', iccid: '1234567890123456789'},
        link: {...healthy.link, address: '192.0.2.104'}});
    await widget.copyDiagnostics();
    const diagnostics = query('.cellular-diagnostics-text');
    assert.equal(diagnostics.hidden, false);
    assert.equal(diagnostics.selectionEnd, diagnostics.value.length);
    assert.match(diagnostics.value, /Widget: 3\.1\.0\nOPNsense: 26\.7\.11p1\nModem: RM502Q-AE/);
    assert.match(diagnostics.value, /Data link: PPP over USB serial/);
    assert.doesNotMatch(diagnostics.value, /Example Mobile|23430|internet\.example|cuaU|ppp7|192\.0\.2|1234567890|3240453/);
    Object.defineProperty(window.navigator, 'clipboard', {value: {writeText: async text => {
        assert.equal(text, diagnostics.value);
    }}});
    await widget.copyDiagnostics();
    assert.equal(diagnostics.hidden, true);
    assert.equal(query('.cellular-diagnostics-feedback').textContent, 'Diagnostics copied.');

    widget.ajaxCall = () => new Promise(resolve => setTimeout(() => resolve({...healthy, sampledAt: clock}), 480));
    const slow = widget.onWidgetTick();
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(query('.cellular-activity').getAttribute('aria-label'), 'Fetching reading…');
    await slow;
    assert.equal(query('.cellular-activity').getAttribute('aria-label'), 'Waiting');
    widget.ajaxCall = async () => ({...healthy, sampledAt: clock, collecting: true});
    await widget.onWidgetTick();
    assert.equal(query('.cellular-activity').getAttribute('aria-label'), 'Reading modem…');

    widget.ajaxCall = async () => ({
        ...healthy, sampledAt: ++clock, wan: 'offline', registration: 'searching', sim: 'missing', radioTechnology: null,
        cells: [], otherCarriers: [], antennaRsrp: {}
    });
    await widget.onWidgetTick();
    assert.equal(query('[data-field=sim]').textContent, 'Missing');
    assert.equal(query('.cellular-radios').hidden, true);
    assert.equal(query('.cellular-antennas table').hidden, true);
    assert.equal(query('.cellular-network-technology').hidden, true);
    assert.equal(query('.cellular-modem').open, true);
    assert.equal(query('.cellular-firmware code').textContent, healthy.modem.firmware);
    assert.ok(query('.cellular-firmware code wbr'));
    widget.ajaxCall = async () => reply;
    await render({...healthy, sampledAt: ++clock, cells: [healthy.cells[0]], radioTechnology: 'LTE'});
    assert.equal(query('.cellular-network-technology').textContent, 'LTE');
    assert.equal(query('.cellular-network-technology').title, '4G LTE');
    for (const generation of ['G', 'EDGE', '3G', 'H+']) {
        await render({...healthy, sampledAt: ++clock, cells: [], radioTechnology: generation});
        assert.equal(query('.cellular-network-technology').textContent, generation);
    }
    await render({...healthy, sampledAt: ++clock});
    await new Promise(resolve => window.requestAnimationFrame(() => resolve()));
    const updatesBeforeHelp = gridUpdates;
    window.innerWidth = 390;
    window.innerHeight = 350;
    const trigger = query('.cellular-radio [aria-label="RSRP explanation"]');
    const popover = document.getElementById(trigger.getAttribute('aria-controls'));
    let shown = 0;
    let hidden = 0;
    popover.showPopover = () => shown++;
    popover.hidePopover = () => hidden++;
    Object.defineProperties(popover, {offsetWidth: {value: 280}, offsetHeight: {value: 64}});
    trigger.getBoundingClientRect = () => ({left: 335, right: 370, top: 310, bottom: 332});
    trigger.closest('.cellular-metrics').getBoundingClientRect = () => ({bottom: 342});
    trigger.closest('.cellular-radio').getBoundingClientRect = () => ({top: 250});
    $(trigger).trigger('mouseenter');
    assert.equal(shown, 1);
    assert.equal(popover.hidden, false);
    assert.equal(popover.getAttribute('popover'), 'manual');
    assert.equal(popover.style.left, '102px');
    assert.equal(popover.style.top, '180px');
    trigger.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    assert.equal(hidden, 1);
    assert.equal(popover.hidden, true);
    await new Promise(resolve => window.requestAnimationFrame(() => resolve()));
    assert.equal(gridUpdates, updatesBeforeHelp);
    const css = readFileSync(resolve(widgetDirectory, 'CellularBackup.css'), 'utf8');
    assert.match(css, /\.cellular-help-panel\s*\{\s*position: fixed;/);

    const lastRadioSample = widget.sampledAt;
    clock++;
    await render({...healthy, sampledAt: lastRadioSample, refreshFailed: true, modemIssue: 'noPort',
        link: {interface: 'ue1', transport: 'USB Ethernet', state: 'active', defaultFamilies: [4, 6], sampledAt: clock}});
    assert.equal(query('.cellular-state').textContent, 'Active WAN');
    assert.equal(query('.cellular-state').title, 'Default route for IPv4 and IPv6');
    assert.match(query('.cellular-notice').textContent, /Showing last known reading.*AT diagnostics unavailable/);
    assert.equal(query('#cellular-backup-status').dataset.linkFreshness, '');
    assert.equal(query('[data-modem-field=dataLink] code').textContent, 'USB Ethernet · ue1');
    assert.equal(query('[data-modem-field=dataPort]').hidden, true);
    assert.equal(query('[data-modem-field=apn]').hidden, true);

    await render({ok: false, refreshFailed: true, modemIssue: 'busyPort',
        link: {state: 'unassigned', interfaceIssue: 'selectInterface', sampledAt: ++clock}});
    assert.match(query('.cellular-notice').textContent, /AT port is busy.*Multiple cellular interfaces found/);

    clock++;
    await render({...healthy, sampledAt: clock, modem: {...healthy.modem, usbMode: 'MBIM'},
        link: {interface: 'umb1', transport: 'MBIM', state: 'standby', defaultFamilies: [], sampledAt: clock}});
    assert.equal(query('.cellular-state').textContent, 'WAN standby');
    assert.equal(query('[data-modem-field=dataLink] code').textContent, 'MBIM · umb1');
    assert.equal(query('[data-modem-field=usbMode] code').textContent, 'MBIM');
    assert.equal(visible('.cellular-notice'), false);

    clock += 120;
    widget.updateFreshness();
    assert.equal(query('#cellular-backup-status').dataset.linkFreshness, 'stale');
    const legacy = {...healthy, sampledAt: ++clock, modem: {...healthy.modem,
        dataInterface: 'ppp7', dataPort: '/dev/cuaU7.2', apn: 'internet.example'}};
    delete legacy.link;
    await render(legacy);
    assert.equal(query('[data-modem-field=dataLink] code').textContent, 'PPP over USB serial · ppp7');
    assert.equal(query('[data-modem-field=dataPort] code').textContent, '/dev/cuaU7.2');
    console.log('Verified transport changes, stale radio with fresh WAN status, legacy cache, carrier layout, floating help, and clipboard fallback.');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => {
    widget.onWidgetClose();
    window.close();
});
