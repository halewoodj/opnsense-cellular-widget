// Default terrestrial LTE and NR RSRP thresholds from Android's SignalStrengthTest.
const LTE_RSRP_THRESHOLDS = [-128, -118, -108, -98];
const NR_RSRP_THRESHOLDS = [-125, -115, -105, -95];
const STALE_AFTER_SECONDS = 120;
const FETCH_INDICATOR_DELAY = 400;
const WIDGET_VERSION = '3.1.0';
const REGISTRATION_LABELS = {
    registered: 'Registered', roaming: 'Roaming', searching: 'Searching', denied: 'Registration denied',
    unregistered: 'Not registered', emergency: 'Emergency service only', unknown: 'Unknown'
};
const SIM_LABELS = {
    ready: 'Ready', missing: 'Missing', pin: 'PIN required', puk: 'PUK required',
    initializing: 'Initialising', locked: 'Locked', failure: 'SIM error', unsupported: 'SIM rejected'
};
const WAN_LABELS = {
    active: 'Active WAN', standby: 'WAN standby', connected: 'WAN connected', offline: 'WAN offline',
    unassigned: 'WAN unassigned', unknown: 'WAN status unavailable'
};
const MODEM_ISSUES = {
    noPort: 'AT diagnostics unavailable. Set the dedicated AT port in cellular-widget.json.',
    selectPort: 'Multiple modem layouts found. Set the dedicated AT port in cellular-widget.json.',
    busyPort: 'The AT port is busy. Select an unused AT port.',
    reservedPort: 'The AT port is reserved for PPP. Select a separate AT port.',
    missingPort: 'The AT port is missing. Check the modem connection and port setting.',
    invalidPort: 'The AT port setting does not point to a serial device.',
    noResponse: 'No modem diagnostic response. Check that the AT port is correct.',
    settings: 'Check the settings in cellular-widget.json.'
};
const INTERFACE_ISSUES = {
    missingInterface: 'No cellular interface found. Check Interfaces → Assignments and the widget settings.',
    selectInterface: 'Multiple cellular interfaces found. Set the interface in cellular-widget.json.'
};
const ACTIVITY_LABELS = {
    waiting: 'Waiting', fetching: 'Fetching reading…', reading: 'Reading modem…', retry: 'Waiting to retry'
};
const ACCESS_LABELS = {
    '2G': '2G GSM', G: 'GPRS', EDGE: 'EDGE', '3G': '3G', H: 'HSPA', 'H+': 'HSPA+', LTE: '4G LTE', '5G': '5G'
};
const METRICS = [
    ['rsrp', 'RSRP', 'dBm', 'Reference Signal Received Power. This measures the strength of the cell’s reference signal. A less negative value means a stronger signal. The bars use this reading.'],
    ['rsrq', 'RSRQ', 'dB', 'Reference Signal Received Quality. This measures how cleanly the reference signal is received. A value closer to zero means better quality.'],
    ['sinr', 'SINR', 'dB', 'Signal to Interference plus Noise Ratio. Higher values mean the wanted signal is stronger relative to interference and noise.']
];
const RECEIVE_PATHS = [
    ['PRX', 'Primary receive path.'],
    ['DRX', 'Diversity receive path. It gives the modem a second view of the signal.'],
    ['RX2', 'Additional receive path 2. Availability depends on the radio and band.'],
    ['RX3', 'Additional receive path 3. Availability depends on the radio and band.']
];

export default class CellularBackup extends BaseWidget {
    constructor(config) {
        super(config);
        this.tickTimeout = 15;
        this.cards = new Map();
        this.nextCardId = 0;
        this.repositionHelp = () => this.positionHelp();
    }

    getGridOptions() {
        // Let the dashboard size the widget as carrier cards and details open.
        return { w: 4, minW: 2 };
    }

    getMarkup() {
        const widget = $(`
            <div id="cellular-backup-status">
                <link rel="stylesheet" href="/ui/js/widgets/CellularBackup.css?v=${WIDGET_VERSION}">
                <div class="cellular-notice" role="status">Waiting for the first modem reading</div>
                <div class="cellular-overview" hidden>
                    <div class="cellular-summary" tabindex="-1">
                        <span class="cellular-network">
                            <strong class="cellular-network-name">Network unavailable</strong>
                            <span class="cellular-network-technology" hidden></span>
                        </span>
                        <span class="cellular-state" hidden></span>
                    </div>
                    <dl class="cellular-service" hidden>
                        <div><dt>Registration</dt><dd data-field="registration"></dd></div>
                        <div><dt>SIM</dt><dd data-field="sim"></dd></div>
                    </dl>
                </div>
                <div class="cellular-radios" hidden></div>
                <p class="cellular-no-signal" hidden>Signal readings unavailable</p>
                <div class="cellular-extra" hidden>
                    <strong>Other secondary carriers</strong>
                    <ul></ul>
                </div>
                <details class="cellular-section cellular-antennas" hidden>
                    <summary>
                        <span>Antenna signal <small>RSRP</small></span>
                        <span class="cellular-chevron" aria-hidden="true"></span>
                    </summary>
                    <div class="cellular-section-body">
                        <table class="cellular-antenna-readings">
                            <caption>Receive path power in dBm</caption>
                            <thead><tr><th scope="col">Radio</th></tr></thead>
                            <tbody></tbody>
                        </table>
                        <div class="cellular-help-panels"></div>
                        <p class="cellular-no-signal" hidden>Antenna readings unavailable</p>
                    </div>
                </details>
                <details class="cellular-section cellular-modem" hidden>
                    <summary>
                        <span class="cellular-modem-heading">
                            <span>Modem details</span>
                            <small class="cellular-model" hidden></small>
                        </span>
                        <span class="cellular-chevron" aria-hidden="true"></span>
                    </summary>
                    <div class="cellular-section-body">
                        <dl class="cellular-modem-facts">
                            <div class="cellular-firmware" hidden>
                                <dt>Firmware</dt>
                                <dd>
                                    <code></code>
                                    <button type="button" class="cellular-copy cellular-copy-firmware" aria-label="Copy firmware version">Copy</button>
                                </dd>
                            </div>
                            <div class="cellular-plmn" hidden><dt></dt><dd><code></code></dd></div>
                            <div data-modem-field="usbMode" hidden><dt></dt><dd><code></code></dd></div>
                            <div data-modem-field="dataLink" hidden><dt>Data link</dt><dd><code></code></dd></div>
                            <div data-modem-field="apn" hidden><dt>PPP APN</dt><dd><code></code></dd></div>
                            <div data-modem-field="dataPort" hidden><dt>PPP port</dt><dd><code></code></dd></div>
                            <div data-modem-field="atPort" hidden><dt>AT port</dt><dd><code></code></dd></div>
                        </dl>
                        <div class="cellular-help-panels"></div>
                        <p class="cellular-copy-feedback" role="status"></p>
                        <p class="cellular-no-signal cellular-no-modem-details" hidden>Modem details unavailable</p>
                    </div>
                </details>
                <div class="cellular-footer">
                    <span class="cellular-updated" hidden>Updated <time></time><span class="cellular-age"></span></span>
                    <button type="button" class="cellular-copy cellular-diagnostics-button">Copy diagnostics</button>
                    <span class="cellular-activity" role="img" data-activity="waiting" aria-label="Waiting" title="Waiting"></span>
                </div>
                <textarea class="cellular-diagnostics-text" aria-label="Shareable diagnostics" rows="5" readonly hidden></textarea>
                <p class="cellular-diagnostics-feedback" role="status" hidden></p>
            </div>
        `);

        const antenna = widget.find('.cellular-antennas');
        for (const [path, description] of RECEIVE_PATHS) {
            const [button, panel] = this.help(path, description, `cellular-path-${path.toLowerCase()}`);
            antenna.find('thead tr').append($('<th scope="col">').append(button));
            antenna.find('.cellular-help-panels').append(panel);
        }
        for (const [mode, label] of [['LTE', 'LTE'], ['NR5G', '5G NR']]) {
            const row = $('<tr>').attr('data-mode', mode).append($('<th scope="row">').text(label));
            for (const [path] of RECEIVE_PATHS) {
                row.append($('<td>').attr('data-path', path));
            }
            antenna.find('tbody').append(row);
        }

        const [plmnButton, plmnPanel] = this.help(
            'PLMN',
            'Public Land Mobile Network. This code identifies the country and network.',
            'cellular-plmn-tip'
        );
        widget.find('.cellular-plmn dt').append(plmnButton);
        widget.find('.cellular-modem .cellular-help-panels').append(plmnPanel);
        const [usbButton, usbPanel] = this.help(
            'USB mode',
            'The modem’s configured USB network adapter mode. Data link shows how OPNsense connects. The AT port is used for status readings.',
            'cellular-usb-mode-tip'
        );
        widget.find('[data-modem-field="usbMode"] dt').append(usbButton);
        widget.find('.cellular-modem .cellular-help-panels').append(usbPanel);
        return widget;
    }

    async onMarkupRendered() {
        this.root = $('#cellular-backup-status');
        this.sampledAt = null;
        this.link = null;
        this.modemReading = null;
        this.refreshIssue = '';
        this.collecting = false;
        this.root.find('link').one('load', () => this.requestGridUpdate());
        this.root[0].addEventListener('toggle', event => {
            if (!(event.target instanceof HTMLDetailsElement)) {
                return;
            }
            if (this.helpButton && !event.target.open && event.target.contains(this.helpButton)) {
                this.closeHelp();
            }
            this.requestGridUpdate();
        }, true);
        this.root.on('click', '.cellular-copy-firmware', () => void this.copyFirmware());
        this.root.on('click', '.cellular-diagnostics-button', () => void this.copyDiagnostics());
        this.root.on('click', '.cellular-cell-details > summary', event => {
            event.preventDefault();
            this.toggleCellRow(event.currentTarget.parentElement);
        });
        this.bindHelp();
        this.ageTimer = window.setInterval(() => this.updateFreshness(), 1000);
    }

    onWidgetClose() {
        this.closeHelp();
        window.clearInterval(this.ageTimer);
        window.clearTimeout(this.collectionTimer);
        window.clearTimeout(this.helpTimer);
        window.clearTimeout(this.copyTimer);
        window.cancelAnimationFrame(this.gridFrame);
        this.gridFrame = 0;
        this.root = null;
        this.cards.clear();
        super.onWidgetClose();
    }

    onVisibilityChanged(visible) {
        super.onVisibilityChanged(visible);
        if (visible) {
            this.updateFreshness();
            void this.onWidgetTick();
        }
    }

    onWidgetResize(_element, width) {
        if (width === this.widgetWidth) {
            return false;
        }
        this.widgetWidth = width;
        return true;
    }

    requestGridUpdate() {
        if (!this.gridFrame) {
            this.gridFrame = window.requestAnimationFrame(() => {
                this.gridFrame = 0;
                this.config.callbacks?.updateGrid();
                this.positionHelp();
            });
        }
    }

    help(label, description, id) {
        const button = $('<button type="button">').addClass('cellular-help-trigger')
            .attr({
                'aria-label': `${label} explanation`,
                'aria-expanded': 'false',
                'aria-controls': id,
                'aria-describedby': id
            }).text(label);
        const panel = $('<p>').addClass('cellular-help-panel')
            .attr({id, role: 'tooltip', popover: 'manual'}).prop('hidden', true).text(description);
        return [button, panel];
    }

    openHelp(button) {
        window.clearTimeout(this.helpTimer);
        if (button === this.helpButton) {
            return;
        }
        this.closeHelp();
        this.helpButton = button;
        this.helpPanel = document.getElementById(button.getAttribute('aria-controls'));
        button.setAttribute('aria-expanded', 'true');
        this.helpPanel.hidden = false;
        this.helpPanel.showPopover?.();
        this.positionHelp();
        if (this.helpButton) {
            window.addEventListener('scroll', this.repositionHelp, true);
            window.addEventListener('resize', this.repositionHelp);
            window.visualViewport?.addEventListener('scroll', this.repositionHelp);
            window.visualViewport?.addEventListener('resize', this.repositionHelp);
        }
    }

    positionHelp() {
        if (!this.helpButton) {
            return;
        }
        const button = this.helpButton;
        const rect = button.getBoundingClientRect();
        const viewport = window.visualViewport;
        const left = viewport?.offsetLeft ?? 0;
        const top = viewport?.offsetTop ?? 0;
        const width = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
        const height = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);
        if (rect.bottom < top || rect.top > top + height || rect.right < left || rect.left > left + width) {
            this.closeHelp();
            return;
        }

        const margin = 8;
        const gap = 6;
        const panel = this.helpPanel;
        panel.style.maxWidth = `${Math.max(1, Math.min(300, width - margin * 2))}px`;
        panel.style.maxHeight = `${Math.max(1, height - margin * 2)}px`;
        const metrics = button.closest('.cellular-metrics');
        const below = (metrics?.getBoundingClientRect().bottom ?? rect.bottom) + gap;
        const above = (metrics?.closest('.cellular-radio')?.getBoundingClientRect().top ?? rect.top)
            - gap - panel.offsetHeight;
        const bestTop = below + panel.offsetHeight <= top + height - margin || above < top + margin ? below : above;
        panel.style.top = `${Math.max(top + margin, Math.min(bestTop, top + height - margin - panel.offsetHeight))}px`;
        panel.style.left = `${Math.max(left + margin, Math.min(rect.left, left + width - margin - panel.offsetWidth))}px`;
    }

    closeHelp() {
        window.clearTimeout(this.helpTimer);
        if (this.helpButton) {
            this.helpButton.setAttribute('aria-expanded', 'false');
            this.helpPanel.hidePopover?.();
            this.helpPanel.hidden = true;
            this.helpButton = null;
            this.helpPanel = null;
            this.helpPinned = false;
            window.removeEventListener('scroll', this.repositionHelp, true);
            window.removeEventListener('resize', this.repositionHelp);
            window.visualViewport?.removeEventListener('scroll', this.repositionHelp);
            window.visualViewport?.removeEventListener('resize', this.repositionHelp);
        }
    }

    bindHelp() {
        const button = '.cellular-help-trigger';
        const scheduleClose = () => {
            window.clearTimeout(this.helpTimer);
            this.helpTimer = window.setTimeout(() => {
                if (!this.helpPinned
                    && !this.helpButton?.matches(':hover, :focus-visible')
                    && !this.helpPanel?.matches(':hover')) {
                    this.closeHelp();
                }
            }, 250);
        };
        this.root
            .on('mouseenter focusin', button, event => this.openHelp(event.currentTarget))
            .on('mouseleave', `${button}, .cellular-help-panel`, scheduleClose)
            .on('mouseenter', '.cellular-help-panel', () => window.clearTimeout(this.helpTimer))
            .on('focusout', button, event => {
                if (event.currentTarget === this.helpButton) {
                    this.helpPinned = false;
                    scheduleClose();
                }
            })
            .on('click', button, event => {
                if (event.currentTarget === this.helpButton && this.helpPinned) {
                    this.closeHelp();
                } else {
                    this.openHelp(event.currentTarget);
                    this.helpPinned = true;
                }
            })
            .on('keydown', event => {
                if (event.key === 'Escape' && this.helpButton) {
                    event.stopPropagation();
                    this.closeHelp();
                }
            });
    }

    toggleCellRow(details) {
        const top = details.closest('.cellular-radio').getBoundingClientRect().top;
        const open = !details.open;
        const neighboring = Array.from(this.root.find('.cellular-cell-details')).filter(disclosure =>
            !disclosure.hidden && Math.abs(disclosure.closest('.cellular-radio').getBoundingClientRect().top - top) < 1
        );
        for (const disclosure of neighboring) {
            disclosure.open = open;
        }
    }

    createCard() {
        const card = $(`
            <article class="cellular-radio">
                <div class="cellular-radio-heading">
                    <div class="cellular-radio-name">
                        <strong class="cellular-mode"></strong>
                        <span class="cellular-band" hidden></span>
                        <span class="cellular-carrier-state" hidden></span>
                        <span class="cellular-radio-link" hidden></span>
                    </div>
                    <span class="cellular-bars" role="img" hidden>
                        <span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span>
                    </span>
                </div>
                <dl class="cellular-metrics" hidden></dl>
                <p class="cellular-no-signal" hidden>Signal readings unavailable</p>
                <div class="cellular-help-panels"></div>
                <details class="cellular-section cellular-cell-details" hidden>
                    <summary>
                        <span>Cell details</span>
                        <span class="cellular-chevron" aria-hidden="true"></span>
                    </summary>
                    <dl class="cellular-cell-facts"></dl>
                </details>
            </article>
        `);
        const cardId = this.nextCardId++;
        for (const [field, label, unit, description] of METRICS) {
            const [button, panel] = this.help(label, description, `cellular-radio-${cardId}-${field}`);
            card.find('.cellular-metrics').append($('<div>').append(
                $('<dt>').append(button),
                $('<dd>').attr('data-metric', field).append(
                    $('<span>').addClass('cellular-metric-value'),
                    $('<small>').text(` ${unit}`)
                )
            ));
            card.find('.cellular-help-panels').append(panel);
        }
        for (const field of ['cellId', 'pci', 'channel', 'tac', 'downlinkMhz', 'spacingKhz']) {
            card.find('.cellular-cell-facts').append($('<div>').attr('data-fact', field).append($('<dt>'), $('<dd>')));
        }
        return card;
    }

    updateCard(card, cell, radio, anchor) {
        const {mode, band, nr} = radio;
        const link = mode === '5G NSA' && anchor ? `via ${anchor.mode} ${anchor.band}`.trimEnd() : '';
        const role = cell.carrierState === 'active' ? 'Active secondary' :
            cell.carrierState === 'idle' ? 'Configured, idle' : radio.key === anchor?.key ? 'Anchor' : 'Serving';
        card.attr('data-radio', nr ? 'nr' : 'lte');
        card.find('.cellular-mode').text(mode);
        card.find('.cellular-band').text(band).prop('hidden', !band);
        card.find('.cellular-carrier-state').text(role).attr('data-activity', cell.carrierState ?? '')
            .prop('hidden', Boolean(link) && !cell.carrierState);
        card.find('.cellular-radio-link').text(link).prop('hidden', !link);

        const bars = card.find('.cellular-bars');
        const hasPower = Number.isFinite(cell.rsrp);
        bars.prop('hidden', !hasPower);
        if (hasPower) {
            const thresholds = nr ? NR_RSRP_THRESHOLDS : LTE_RSRP_THRESHOLDS;
            const level = thresholds.filter(threshold => cell.rsrp >= threshold).length;
            bars.attr('aria-label', `${mode} signal strength ${level} of 4 bars`);
            bars.children().removeClass('filled').slice(0, level).addClass('filled');
        }

        const hasMetrics = METRICS.some(([field]) => Number.isFinite(cell[field]));
        card.find('.cellular-metrics').prop('hidden', !hasMetrics);
        card.find('.cellular-no-signal').prop('hidden', hasMetrics);
        for (const [field] of METRICS) {
            const reading = card.find(`[data-metric="${field}"]`);
            const value = cell[field];
            const valid = Number.isFinite(value);
            reading.find('.cellular-metric-value').text(valid ? displayNumber(value) : '—');
            reading.find('small').prop('hidden', !valid);
        }

        const facts = [
            ['cellId', 'Cell ID', cell.cellId != null ? `${hex(cell.cellId)} · ${cell.cellId}` :
                (mode === '5G NSA' ? 'Unavailable in NSA' : null)],
            ['pci', 'PCI', cell.pci],
            ['channel', nr ? 'NR-ARFCN' : 'EARFCN', cell.channel],
            ['tac', 'TAC', cell.tac == null ? null : hex(cell.tac)],
            ['downlinkMhz', 'Downlink width', cell.downlinkMhz == null ? null : `${cell.downlinkMhz} MHz`],
            ['spacingKhz', 'Subcarrier spacing', cell.spacingKhz == null ? null : `${cell.spacingKhz} kHz`]
        ];
        for (const [field, label, value] of facts) {
            const row = card.find(`[data-fact="${field}"]`).prop('hidden', value == null);
            row.find('dt').text(label);
            row.find('dd').text(value ?? '');
        }
        card.find('.cellular-cell-details').prop('hidden', !facts.some(([, , value]) => value != null));
    }

    renderRadios(cells, anchor) {
        const list = this.root.find('.cellular-radios');
        const entries = cells.map(cell => ({cell, radio: radioIdentity(cell)}));
        const seen = new Set(entries.map(({radio}) => radio.key));
        for (const [key, card] of this.cards) {
            if (!seen.has(key)) {
                if (this.helpButton && card[0].contains(this.helpButton)) {
                    this.closeHelp();
                }
                card.remove();
                this.cards.delete(key);
            }
        }

        for (const [index, {cell, radio}] of entries.entries()) {
            let card = this.cards.get(radio.key);
            if (!card) {
                card = this.createCard();
                this.cards.set(radio.key, card);
            }
            const next = list[0].children[index] ?? null;
            if (card[0] !== next) {
                // Keep focus inside a retained card if the modem changes their order.
                const focused = card[0].contains(document.activeElement) ? document.activeElement : null;
                list[0].insertBefore(card[0], next);
                focused?.focus({preventScroll: true});
            }
            this.updateCard(card, cell, radio, anchor);
        }

        list.prop('hidden', entries.length === 0);
        this.root.children('.cellular-no-signal').prop('hidden', entries.length > 0);
    }

    renderAntennas(readings) {
        const section = this.root.find('.cellular-antennas').prop('hidden', readings == null);
        const valid = Object.values(readings ?? {}).some(row => Array.isArray(row));
        section.find('table').prop('hidden', !valid);
        section.find('.cellular-no-signal').prop('hidden', valid);
        for (const row of section.find('tbody tr')) {
            const values = readings?.[row.dataset.mode];
            row.hidden = !Array.isArray(values);
            if (!row.hidden) {
                for (const [index, cell] of Array.from(row.cells).slice(1).entries()) {
                    cell.textContent = Number.isFinite(values[index]) ? displayNumber(values[index]) : '—';
                }
            }
        }
    }

    renderModem(modem, plmn, link) {
        const section = this.root.find('.cellular-modem');
        const model = [modem.manufacturer, modem.model].filter(Boolean).join(' ');
        const firmware = modem.firmware || '';
        const fields = {
            usbMode: modem.usbMode,
            dataLink: link?.interface ? `${link.transport ?? 'Network interface'} · ${link.interface}` : '',
            apn: link?.apn,
            dataPort: link?.dataPort,
            atPort: modem.atPort
        };
        const hasDetails = Boolean(firmware || plmn || Object.values(fields).some(Boolean));
        section.prop('hidden', !model && !hasDetails);
        section.find('.cellular-model').text(model).prop('hidden', !model);
        const version = section.find('.cellular-firmware code');
        if (version.text() !== firmware) {
            const separator = firmware.indexOf('_');
            if (separator < 0) {
                version.text(firmware);
            } else {
                version.empty().append(
                    document.createTextNode(firmware.slice(0, separator + 1)),
                    $('<wbr>'),
                    document.createTextNode(firmware.slice(separator + 1))
                );
            }
            section.find('.cellular-copy-feedback').text('');
        }
        section.find('.cellular-firmware').prop('hidden', !firmware);
        section.find('.cellular-plmn').prop('hidden', !plmn).find('code').text(plmn || '');
        for (const [name, value] of Object.entries(fields)) {
            section.find(`[data-modem-field="${name}"]`).prop('hidden', !value).find('code').text(value || '');
        }
        section.find('.cellular-no-modem-details').prop('hidden', hasDetails);
    }

    async writeClipboard(value) {
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(value);
                return true;
            } catch {
                // This dashboard may open by IP on a local HTTP connection.
            }
        }
        return false;
    }

    async copyFirmware() {
        const root = this.root;
        const code = root.find('.cellular-firmware code')[0];
        if (!code.textContent) {
            return;
        }
        let copied = await this.writeClipboard(code.textContent);
        if (this.root !== root) {
            return;
        }
        const feedback = root.find('.cellular-copy-feedback');
        if (!copied) {
            const selection = window.getSelection();
            const previous = Array.from({length: selection.rangeCount}, (_, index) => selection.getRangeAt(index).cloneRange());
            const range = document.createRange();
            range.selectNodeContents(code);
            selection.removeAllRanges();
            selection.addRange(range);
            try {
                copied = document.execCommand('copy');
            } catch {
                copied = false;
            }
            if (copied) {
                selection.removeAllRanges();
                previous.forEach(saved => selection.addRange(saved));
            }
        }
        window.clearTimeout(this.copyTimer);
        feedback.text(copied ? 'Firmware copied' : 'Firmware selected. Use your device’s Copy command.');
        this.requestGridUpdate();
        this.copyTimer = window.setTimeout(() => {
            feedback.text('');
            this.requestGridUpdate();
        }, 5000);
    }

    diagnostics() {
        const modem = this.modemReading?.modem ?? {};
        const fields = [
            ['Widget', WIDGET_VERSION],
            ['OPNsense', /^[0-9][A-Za-z0-9.-]{0,31}$/.test(this.opnsenseVersion) ? this.opnsenseVersion : null],
            ['Modem', /^[A-Za-z][A-Za-z0-9_-]{1,47}$/.test(modem.model ?? '') ? modem.model : null],
            ['Firmware', /^[A-Za-z][A-Za-z0-9_.-]{2,95}$/.test(modem.firmware ?? '') ? modem.firmware : null],
            ['USB mode', /^(QMI \(RmNet\)|ECM|MBIM|RNDIS|NCM|Mode \d{1,3})$/.test(modem.usbMode ?? '') ? modem.usbMode : null],
            ['Data link', ['PPP over USB serial', 'USB Ethernet', 'MBIM', 'QMI (RmNet)', 'Mobile broadband',
                'Network interface', 'PPPoE', 'PPTP', 'L2TP', 'Point-to-point'].includes(this.link?.transport) ? this.link.transport : null],
            ['WAN', WAN_LABELS[this.link?.state]],
            ['WAN setup', INTERFACE_ISSUES[this.link?.interfaceIssue]],
            ['Collector', this.collecting ? 'Reading modem' : this.refreshIssue === 'fetch' ? 'Dashboard refresh failed' :
                this.refreshIssue === 'modem' ? this.modemIssue ?? 'Modem read failed' :
                    !Number.isFinite(this.sampledAt) ? 'Waiting for the first reading' :
                        Date.now() / 1000 - this.sampledAt >= STALE_AFTER_SECONDS ? 'Reading overdue' : 'Current reading']
        ];
        return fields.filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join('\n');
    }

    async copyDiagnostics() {
        const root = this.root;
        const report = this.diagnostics();
        const copied = await this.writeClipboard(report);
        if (this.root !== root) {
            return;
        }
        const output = root.find('.cellular-diagnostics-text').prop('hidden', copied).val(copied ? '' : report);
        root.find('.cellular-diagnostics-feedback').prop('hidden', false).text(copied ? 'Diagnostics copied.' :
            'Copy the selected diagnostic text to share it.');
        if (!copied) {
            output[0].focus();
            output[0].select();
        }
        this.requestGridUpdate();
    }

    renderReading(data) {
        const focused = this.root[0].contains(document.activeElement) ? document.activeElement : null;
        const overview = this.root.find('.cellular-overview').prop('hidden', false);
        const summary = overview.find('.cellular-summary');
        summary.find('.cellular-network-name').text(data.network?.trim() || 'Network unavailable');

        const cells = data.cells ?? [];
        // Older cached samples carry only the active/inactive flag.
        const serving = cells.filter(cell => cell.role === 'serving'
            || (cell.role == null && (!cell.carrierState || /^5G (NSA|SA)/.test(cell.radio))));
        const nsa = serving.some(cell => cell.radio.startsWith('5G NSA'));
        const lte = serving.find(cell => cell.radio.startsWith('LTE'));
        const anchor = nsa && lte ? radioIdentity(lte) : null;
        const sa = serving.some(cell => cell.radio.startsWith('5G SA'));
        const technology = Object.hasOwn(data, 'radioTechnology') ? data.radioTechnology :
            nsa || sa ? '5G' : lte ? 'LTE' : null;
        const accessLabel = technology === '5G' && (nsa || sa) ? (nsa ? '5G non-standalone' : '5G standalone') :
            ACCESS_LABELS[technology];
        summary.find('.cellular-network-technology').text(accessLabel ? technology : '')
            .attr('title', accessLabel ?? '').prop('hidden', !accessLabel);

        const service = overview.find('.cellular-service').prop('hidden', !Object.hasOwn(data, 'registration'));
        service.find('[data-field="registration"]').text(REGISTRATION_LABELS[data.registration] ?? 'Unavailable')
            .attr('data-status', data.registration ?? '');
        service.find('[data-field="sim"]').text(SIM_LABELS[data.sim] ?? 'Unavailable')
            .attr('data-status', data.sim ?? '');

        this.renderRadios(cells, anchor);
        const other = data.otherCarriers ?? [];
        const extra = this.root.find('.cellular-extra').prop('hidden', !other.length);
        extra.find('ul').empty().append(other.map(carrier => {
            const prefix = carrier.band.startsWith('n') ? 'NR-ARFCN' : 'EARFCN';
            const parts = [carrier.band, `${prefix} ${carrier.channel}`];
            if (carrier.pci != null) {
                parts.push(`PCI ${carrier.pci}`);
            }
            return $('<li>').append(
                $('<span>').text(parts.join(' · ')),
                $('<strong>').text(carrier.state === 'idle' ? 'Configured, idle' : 'Activity unavailable')
            );
        }));
        this.renderAntennas(data.antennaRsrp);
        this.modemReading = data;
        if (this.helpButton?.closest('[hidden]')) {
            this.closeHelp();
        }
        if (focused && (!this.root[0].contains(focused) || focused.closest('[hidden]'))) {
            summary[0].focus({preventScroll: true});
        }

        const sample = new Date(data.sampledAt * 1000);
        const updated = this.root.find('.cellular-updated').prop('hidden', false);
        updated.find('time').attr('datetime', sample.toISOString()).text(sample.toLocaleTimeString());
        this.sampledAt = data.sampledAt;
        this.requestGridUpdate();
    }

    renderLink(link) {
        const label = WAN_LABELS[link.state];
        const families = (link.defaultFamilies ?? []).map(version => `IPv${version}`).join(' and ');
        this.root.find('.cellular-overview').prop('hidden', false);
        this.root.find('.cellular-state').text(label ?? '').attr({
            'data-state': link.state ?? '',
            title: families ? `Default route for ${families}` : ''
        }).prop('hidden', !label);
    }

    updateFreshness() {
        if (!this.root) {
            return;
        }

        const age = Number.isFinite(this.sampledAt) ? Math.max(0, Math.floor(Date.now() / 1000) - this.sampledAt) : null;
        if (age != null) {
            const minutes = Math.floor(age / 60);
            const seconds = age % 60;
            const elapsed = minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
            this.root.find('.cellular-age').text(` · ${elapsed} ago`);
        }

        const issue = {fetch: 'Dashboard refresh failed', modem: this.modemIssue ?? 'Modem read failed'}[this.refreshIssue];
        const stale = age != null && (age >= STALE_AFTER_SECONDS || Boolean(issue));
        const setup = INTERFACE_ISSUES[this.link?.interfaceIssue];
        const level = stale ? 'stale' : (age == null && issue) || setup ? 'error' : '';
        const readingNotice = stale ? `Showing last known reading · ${issue ?? 'Modem updates overdue'}` :
            age == null ? issue ?? (setup ? '' : 'Waiting for the first modem reading') : '';
        const message = [readingNotice, setup].filter(Boolean).join(' ');
        const notice = this.root.find('.cellular-notice');
        if (notice.text() !== message || notice.attr('data-level') !== level) {
            notice.text(message).attr('data-level', level).prop('hidden', !message);
            this.root.attr('data-freshness', stale ? 'stale' : '');
            this.requestGridUpdate();
        }
        const linkStale = this.link && Math.floor(Date.now() / 1000) - this.link.sampledAt >= STALE_AFTER_SECONDS;
        this.root.attr('data-link-freshness', linkStale ? 'stale' : '');
    }

    setActivity(state) {
        const activity = this.root.find('.cellular-activity');
        if (activity.attr('data-activity') !== state) {
            const label = ACTIVITY_LABELS[state];
            activity.attr({'data-activity': state, 'aria-label': label, title: label});
        }
    }

    async onWidgetTick() {
        const root = this.root;
        if (!root || this.fetching) {
            return;
        }

        this.fetching = true;
        window.clearTimeout(this.collectionTimer);
        const indicator = window.setTimeout(() => {
            if (this.root === root && !this.collecting) {
                this.setActivity('fetching');
            }
        }, FETCH_INDICATOR_DELAY);
        let data;
        try {
            data = await this.ajaxCall('/api/cellular/status/read');
        } catch {
            data = null;
        } finally {
            window.clearTimeout(indicator);
            this.fetching = false;
        }
        if (this.root !== root) {
            return;
        }

        this.collecting = Boolean(data?.collecting);
        this.opnsenseVersion = data?.opnsenseVersion ?? this.opnsenseVersion;
        const known = data?.ok && Number.isFinite(data.sampledAt);
        this.refreshIssue = data?.refreshFailed ? 'modem' : !data || (!known && Number.isFinite(this.sampledAt)) ? 'fetch' : '';
        this.modemIssue = MODEM_ISSUES[data?.modemIssue];
        const newReading = known && this.sampledAt !== data.sampledAt;
        if (newReading) {
            this.renderReading(data);
        }
        const link = data?.link ?? (known ? legacyLink(data) : null);
        const newLink = link && (this.dataChanged('cellular-link', link) || !this.link);
        if (newLink) {
            this.link = link;
            this.renderLink(link);
        }
        if (newReading || newLink) {
            this.renderModem(this.modemReading?.modem ?? {}, this.modemReading?.plmn, this.link);
            this.requestGridUpdate();
        }
        this.updateFreshness();
        this.setActivity(this.collecting ? 'reading' : this.refreshIssue ? 'retry' : 'waiting');
        if (this.collecting) {
            this.collectionTimer = window.setTimeout(() => void this.onWidgetTick(), 2000);
        }
    }
}

function radioIdentity(cell) {
    const [, mode, band] = /^(.*) ([Bn]\d+)$/.exec(cell.radio) ?? ['', cell.radio, ''];
    const nr = mode.startsWith('5G');
    const key = `${nr ? 'nr' : 'lte'}:${cell.channel ?? (band || mode)}:${cell.pci ?? cell.cellId ?? ''}`;
    return {mode, band, nr, key};
}

function displayNumber(value) {
    return String(value).replace(/^-/, '−');
}

function legacyLink(data) {
    const modem = data.modem ?? {};
    return {
        interface: modem.dataInterface,
        transport: 'PPP over USB serial',
        dataPort: modem.dataPort,
        apn: modem.apn,
        state: data.wan,
        sampledAt: data.sampledAt
    };
}

function hex(value) {
    return `0x${value.toString(16).toUpperCase()}`;
}
