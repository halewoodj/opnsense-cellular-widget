import csv
import fcntl
import ipaddress
import json
import os
import re
import select
import stat
import subprocess
import sys
import tempfile
import termios
import time
import tty
import xml.etree.ElementTree as ET
from pathlib import Path


SETTINGS = Path('/usr/local/etc/cellular-widget.json')
OPNSENSE_CONFIG = '/conf/config.xml'
LOCK = '/var/run/cellular-widget.lock'
CACHE = Path('/var/run/cellular-widget-status.json')
LTE_WIDTHS_MHZ = (1.4, 3, 5, 10, 15, 20)
LTE_CA_WIDTHS_MHZ = {6: 1.4, 15: 3, 25: 5, 50: 10, 75: 15, 100: 20}
NR_WIDTHS_MHZ = (5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 200, 400)
NR_SPACING_KHZ = (15, 30, 60, 120, 240)
REGISTRATION_STATES = ('unregistered', 'registered', 'searching', 'denied', 'unknown', 'roaming')
SIM_STATES = {
    'READY': 'ready', 'SIM PIN': 'pin', 'SIM PUK': 'puk', 'NOT READY': 'initializing',
    '10': 'missing', 'SIM NOT INSERTED': 'missing', '11': 'pin', 'SIM PIN REQUIRED': 'pin',
    '12': 'puk', 'SIM PUK REQUIRED': 'puk', '13': 'failure', 'SIM FAILURE': 'failure',
    '14': 'initializing', 'SIM BUSY': 'initializing', '15': 'unsupported', 'SIM WRONG': 'unsupported',
}
USB_NETWORK_MODES = {0: 'QMI (RmNet)', 1: 'ECM', 2: 'MBIM', 3: 'RNDIS', 5: 'NCM'}
ACCESS_TECHNOLOGIES = {
    'GSM': '2G', 'GPRS': 'G', 'EDGE': 'EDGE',
    'WCDMA': '3G', 'UMTS': '3G', 'TD-SCDMA': '3G',
    'HSDPA': 'H', 'HSUPA': 'H', 'HSPA': 'H', 'HSPA+': 'H+', 'DC-HSPA+': 'H+',
    'LTE': 'LTE', 'TDD LTE': 'LTE', 'FDD LTE': 'LTE',
    'NR5G': '5G', 'TDD NR5G': '5G', 'FDD NR5G': '5G', 'NR5G-NSA': '5G', 'NR5G-SA': '5G',
}


class SettingsError(ValueError):
    pass


class PortError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def read_settings():
    try:
        settings = json.loads(SETTINGS.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    except ValueError as error:
        raise SettingsError('Cellular widget settings must contain valid UTF-8 JSON') from error
    if not isinstance(settings, dict):
        raise SettingsError('Cellular widget settings must be a JSON object')
    if 'interface' in settings and not re.fullmatch(r'(?:wan|lan|opt[0-9]+)', str(settings['interface'])):
        raise SettingsError('Use an OPNsense logical interface name such as opt1')
    if 'at_port' in settings and not re.fullmatch(r'/dev/cua[A-Za-z0-9]+(?:\.[0-9]+)?', str(settings['at_port'])):
        raise SettingsError('Use a local callout serial device for the AT port')
    aliases = settings.get('network_aliases', {})
    if not isinstance(aliases, dict) or any(not isinstance(names, dict) for names in aliases.values()):
        raise SettingsError('Network aliases must map PLMNs to objects of reported and display names')
    return settings


def profile_ports(profile):
    return tuple(port for port in re.split(r'[,\s]+', profile.findtext('ports') or '') if port)


def cellular_assignment(config, requested):
    profiles = {profile.findtext('if'): profile for profile in config.findall('./ppps/ppp')}
    candidates = []
    for item in config.findall('./interfaces/*'):
        name = (item.findtext('if') or '').strip()
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]{0,14}', name):
            continue
        if requested:
            if item.tag == requested:
                candidates.append((item.tag, name, profiles.get(name)))
            continue
        profile = profiles.get(name)
        serial_ppp = profile is not None and profile.findtext('type') == 'ppp' and any(
            port.startswith('/dev/cua') for port in profile_ports(profile))
        description = item.findtext('descr') or ''
        if serial_ppp or re.fullmatch(r'(?:umb|wwan|rmnet|qmi)[0-9]+', name) or re.search(
            r'\b(?:cellular|lte|5g|4g|3g|wwan|mbim)\b', description, re.I
        ):
            candidates.append((item.tag, name, profile))
    if len(candidates) == 1:
        logical, device, profile = candidates[0]
        return {'logicalInterface': logical, 'interface': device}, profile
    issue = 'selectInterface' if len(candidates) > 1 else 'missingInterface'
    return {'interface': '', 'interfaceIssue': issue}, None


def usb_serial_devices(lines):
    devices = {}
    for line in lines:
        item = re.fullmatch(r'dev\.u3g\.(\d+)\.(%desc|ttyname|ttyports):\s*(.*)', line)
        if item:
            unit, field, entry = item.groups()
            devices.setdefault(unit, {})[field] = entry.strip()
    return [f"/dev/cua{entry['ttyname']}" for entry in devices.values()
            if entry.get('ttyports') == '4' and re.fullmatch(r'U[0-9]+', entry.get('ttyname', ''))
            and re.search(r'\bQuectel\b.*\b(?:RG|RM)5[0-9]{2}[A-Z]', entry.get('%desc', ''), re.I)]


def at_candidates(port, ppp_ports, serial_devices):
    if port:
        return (port,)
    matching = [device for device in serial_devices if any(
        item.startswith(device + '.') for item in ppp_ports)]
    devices = matching or serial_devices
    if len(devices) != 1:
        return ()
    # These four-port Quectel layouts reserve the final two serial ports for
    # modem and AT commands. Never probe DM or GNSS ports.
    return tuple(f'{devices[0]}.{suffix}' for suffix in (3, 2))


def check_port(port, reserved):
    spare = os.stat(port)
    if not stat.S_ISCHR(spare.st_mode):
        raise PortError('invalidPort', 'AT port is not a character device')
    for path in reserved:
        if path == port or os.path.realpath(path) == os.path.realpath(port):
            raise PortError('reservedPort', 'AT port is reserved for PPP')
        try:
            active = os.stat(path)
        except FileNotFoundError:
            continue
        if stat.S_ISCHR(active.st_mode) and active.st_rdev == spare.st_rdev:
            raise PortError('reservedPort', 'AT port shares a device with a PPP port')
    holders = subprocess.run(['/usr/bin/fstat', port], capture_output=True, text=True, check=True, timeout=3)
    if len(holders.stdout.splitlines()) != 1:
        raise PortError('busyPort', 'AT port is already open')
    return spare.st_rdev


def query(fd, command, *, include_error=False):
    os.write(fd, command.encode('ascii') + b'\r')
    response = b''
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline and len(response) < 16384:
        ready, _, _ = select.select([fd], [], [], max(0, deadline - time.monotonic()))
        if not ready:
            break
        try:
            chunk = os.read(fd, 4096)
        except BlockingIOError:
            continue
        if not chunk:
            break
        response += chunk
        terminal = re.search(rb'(?:\r|\n)(OK|ERROR|\+CME ERROR:[^\r\n]*)(?:\r|\n)', response)
        if terminal:
            if terminal[1] == b'OK' or include_error:
                return response.decode('ascii', errors='replace').splitlines()
            raise RuntimeError(f'{command} returned an error')
    raise RuntimeError(f'{command} did not return a complete response')


def optional_query(fd, command, *, include_error=False):
    try:
        return query(fd, command, include_error=include_error)
    except RuntimeError:
        return []


def read_modem(port, reserved):
    device_id = check_port(port, reserved)
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        if os.fstat(fd).st_rdev != device_id:
            raise RuntimeError('AT port changed during the read')
        settings = termios.tcgetattr(fd)
        try:
            tty.setraw(fd, termios.TCSANOW)
            serving = optional_query(fd, 'AT+QENG="servingcell"')
            carriers = optional_query(fd, 'AT+QCAINFO')
            network = network_info(optional_query(fd, 'AT+QSPN'))
            if not network['network']:
                network.update(operator_info(optional_query(fd, 'AT+COPS?')))
            modem = modem_info(optional_query(fd, 'ATI'), optional_query(fd, 'AT+QGMR'))
            cells = radio_readings(serving)
            sim = sim_status(optional_query(fd, 'AT+CPIN?', include_error=True))
            if sim is None or sim == 'initializing':
                sim = sim_insertion(optional_query(fd, 'AT+QSIMSTAT?')) or sim
            eps = registration_reply(optional_query(fd, 'AT+CEREG?'), '+CEREG:')
            nr = registration_reply(optional_query(fd, 'AT+C5GREG?'), '+C5GREG:')
            registration = registration_status(eps, nr, cells)
            antennas = antenna_readings(optional_query(fd, 'AT+QRSRP'))
            if not (modem['model'] or cells or sim or registration or antennas):
                raise RuntimeError('The modem did not return diagnostic data')
            has_nr = any(cell['radio'].startswith('5G') for cell in cells)
            network['radioTechnology'] = '5G' if has_nr else access_technology(
                optional_query(fd, 'AT+QNWINFO'), lte_available=bool(cells))
            modem.update({
                'usbMode': usb_mode(optional_query(fd, 'AT+QCFG="usbnet"')),
                'atPort': port,
            })
            return cells, carriers, network, modem, sim, registration, antennas
        finally:
            termios.tcsetattr(fd, termios.TCSANOW, settings)
    finally:
        os.close(fd)


def value(text, minimum, maximum):
    try:
        number = int(text)
    except ValueError:
        return None
    return number if minimum <= number <= maximum else None


def coded_value(field, choices):
    index = value(field, 0, len(choices) - 1)
    return choices[index] if index is not None else None


def hex_identifier(field, digits):
    if re.fullmatch(rf'(?:0[xX])?[0-9A-Fa-f]{{1,{digits}}}', field):
        return int(field, 16)
    return None


def radio_readings(lines):
    cells = []
    connected = False
    for line in lines:
        if not line.startswith('+QENG:'):
            continue
        fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
        if fields[:1] == ['servingcell']:
            connected = fields[1:2] == ['CONNECT']
            fields = fields[2:]
        if not fields:
            continue

        mode = fields[0]
        if mode == 'LTE' and len(fields) >= 15:
            band = value(fields[7], 1, 256)
            rsrp, rsrq = fields[11:13]
            sinr_code = value(fields[14], 0, 25)
            sinr = None if sinr_code is None else 2 * sinr_code - 20
            label = f'LTE B{band}' if band else 'LTE'
            details = {
                'cellId': hex_identifier(fields[4], 7),
                'pci': value(fields[5], 0, 503),
                'channel': value(fields[6], 0, 262143),
                'tac': hex_identifier(fields[10], 4),
                'downlinkMhz': coded_value(fields[9], LTE_WIDTHS_MHZ),
            }
        elif mode == 'NR5G-NSA' and len(fields) >= 9:
            band = value(fields[8], 1, 1024)
            rsrp, raw_sinr, rsrq = fields[4:7]
            sinr = value(raw_sinr, -40, 50)
            label = f'5G NSA n{band}' if band else '5G NSA'
            details = {
                'pci': value(fields[3], 0, 1007),
                'channel': value(fields[7], 0, 3279165),
                'downlinkMhz': coded_value(fields[9], NR_WIDTHS_MHZ) if connected and len(fields) > 9 else None,
                'spacingKhz': coded_value(fields[10], NR_SPACING_KHZ) if len(fields) > 10 else None,
            }
        elif mode == 'NR5G-SA' and len(fields) >= 13:
            band = value(fields[8], 1, 1024)
            rsrp, rsrq, raw_sinr = fields[10:13]
            sinr = value(raw_sinr, -40, 50)
            label = f'5G SA n{band}' if band else '5G SA'
            details = {
                'cellId': hex_identifier(fields[4], 9),
                'pci': value(fields[5], 0, 1007),
                'channel': value(fields[7], 0, 3279165),
                'tac': hex_identifier(fields[6], 6),
                'downlinkMhz': coded_value(fields[9], NR_WIDTHS_MHZ) if connected else None,
                'spacingKhz': coded_value(fields[13], NR_SPACING_KHZ) if len(fields) > 13 else None,
            }
        else:
            continue

        rsrp = value(rsrp, -170, -30)
        if rsrp is not None:
            cells.append({'radio': label, 'role': 'serving', 'rsrp': rsrp,
                          'rsrq': value(rsrq, -40, 0), 'sinr': sinr, **details})
    return cells


def secondary_carriers(lines):
    carriers = {}
    for line in lines:
        if not line.startswith('+QCAINFO:'):
            continue
        fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
        if len(fields) < 5 or fields[0] != 'SCC':
            continue
        band = re.fullmatch(r'(LTE|NR5G) BAND ([0-9]{1,4})', fields[3])
        if not band:
            continue
        technology, number = band.groups()
        is_nr = technology == 'NR5G'
        channel = value(fields[1], 0, 3279165 if is_nr else 262143)
        if channel is None:
            continue
        # Some NR entries contain only a PCI after the band and omit the state.
        state_field, pci_field = fields[4:6] if len(fields) > 5 else ('', fields[4])
        if state_field == '0':
            continue
        pci = value(pci_field, 0, 1007 if is_nr else 503)
        key = (is_nr, channel, pci)
        carrier = {
            'band': ('n' if is_nr else 'B') + number,
            'channel': channel,
            'pci': pci,
            'state': {'1': 'idle', '2': 'active'}.get(state_field),
        }
        if not is_nr:
            carrier['downlinkMhz'] = LTE_CA_WIDTHS_MHZ.get(value(fields[2], 0, 100))
        if not is_nr and len(fields) >= 10:
            rsrp, rsrq, _, sinr = fields[6:10]
            carrier.update({
                'rsrp': value(rsrp, -170, -30),
                'rsrq': value(rsrq, -40, 0),
                'sinr': value(sinr, -40, 50),
            })
        if carrier['state'] or key not in carriers:
            carriers[key] = carrier
    return carriers


def registration_reply(lines, prefix):
    for line in lines:
        if line.startswith(prefix):
            fields = line.partition(':')[2].strip().split(',')
            # The synchronous reply starts with two numeric fields. URCs may
            # carry a single state or a state followed by a quoted area code.
            if len(fields) >= 2 and fields[0].strip().isdecimal() and fields[1].strip().isdecimal():
                code = fields[1].strip()
                return 'emergency' if code == '8' else coded_value(code, REGISTRATION_STATES) or 'unknown'
    return None


def registration_status(eps, nr, cells):
    if any(cell['radio'].startswith('5G SA') for cell in cells):
        return nr
    if cells:
        return eps
    # During acquisition neither radio may have any serving-cell readings.
    for status in ('registered', 'roaming', 'searching', 'denied', 'emergency', 'unregistered', 'unknown'):
        if status in (eps, nr):
            return status
    return None


def sim_status(lines):
    for line in lines:
        prefix, _, response = line.partition(':')
        if prefix in ('+CPIN', '+CME ERROR'):
            response = response.strip().upper()
            if response in SIM_STATES:
                return SIM_STATES[response]
            if prefix == '+CPIN' and response.startswith('PH-'):
                return 'locked'
    return None


def sim_insertion(lines):
    for line in lines:
        if line.startswith('+QSIMSTAT:'):
            fields = line.partition(':')[2].strip().split(',')
            if len(fields) == 2 and fields[1].strip() == '0':
                return 'missing'
    return None


def antenna_readings(lines):
    paths = {}
    for line in lines:
        if line.startswith('+QRSRP:'):
            fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
            if len(fields) == 5 and fields[4] in ('LTE', 'NR5G'):
                readings = [value(field, -140, -44) for field in fields[:4]]
                if any(reading is not None for reading in readings):
                    paths[fields[4]] = readings
    return paths


def network_info(lines):
    for line in lines:
        if line.startswith('+QSPN:'):
            fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
            if len(fields) != 5:
                continue
            names = fields[:2]
            if fields[3] == '1':
                names = []
                for name in fields[:2]:
                    try:
                        names.append(bytes.fromhex(name).decode('utf-16-be'))
                    except ValueError:
                        continue
            elif fields[3] != '0':
                names = []
            plmn = fields[4] if re.fullmatch(r'\d{5,6}', fields[4]) else ''
            name = next((name.strip() for name in names if name.strip()), '')
            return {'network': name, 'plmn': plmn}
    return {'network': '', 'plmn': ''}


def access_technology(lines, *, lte_available=False):
    technologies = set()
    no_service = False
    for line in lines:
        if line.startswith('+QNWINFO:'):
            fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
            if fields:
                kind = fields[0].strip().upper()
                no_service = no_service or kind in ('NONE', 'NO SERVICE')
                if kind in ACCESS_TECHNOLOGIES:
                    technologies.add(ACCESS_TECHNOLOGIES[kind])
    for label in ('5G', 'LTE', 'H+', 'H', '3G', 'EDGE', 'G', '2G'):
        if label in technologies:
            return label
    return 'LTE' if lte_available and not no_service else None


def operator_info(lines):
    for line in lines:
        if line.startswith('+COPS:'):
            fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
            if len(fields) >= 3:
                if fields[1] in ('0', '1'):
                    return {'network': fields[2].strip()}
                if fields[1] == '2' and re.fullmatch(r'\d{5,6}', fields[2]):
                    return {'plmn': fields[2]}
    return {}


def modem_info(identification, firmware_reply):
    revision = next((line.partition(':')[2].strip() for line in identification
                     if line.lower().startswith('revision:')), '')
    labels = [line.strip() for line in identification
              if line.strip() and line not in ('ATI', 'OK') and not line.startswith('+')
              and not line.lower().startswith('revision:')]
    firmware = next((line.strip() for line in firmware_reply
                     if line not in ('AT+QGMR', 'OK') and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{2,95}', line.strip())), revision)
    manufacturer, model, *_ = labels + ['', '']
    return {'manufacturer': manufacturer, 'model': model, 'firmware': firmware}


def usb_mode(lines):
    for line in lines:
        if line.startswith('+QCFG:'):
            fields = next(csv.reader([line.partition(':')[2]], skipinitialspace=True))
            if len(fields) >= 2 and fields[0] == 'usbnet':
                code = value(fields[1], 0, 255)
                if code is not None:
                    return USB_NETWORK_MODES.get(code, f'Mode {code}')
    return None


def link_transport(interface, profile):
    if profile is not None and profile.findtext('type') != 'ppp':
        return {'pppoe': 'PPPoE', 'pptp': 'PPTP', 'l2tp': 'L2TP'}.get(profile.findtext('type'), 'Point-to-point')
    if profile is not None or re.fullmatch(r'ppp[0-9]+', interface):
        return 'PPP over USB serial'
    for pattern, label in (
        (r'(?:umb|mbim)[0-9]+', 'MBIM'),
        (r'(?:ue|cdce|urndis)[0-9]+', 'USB Ethernet'),
        (r'(?:qmi|rmnet)[0-9]+', 'QMI (RmNet)'),
        (r'wwan[0-9]+', 'Mobile broadband'),
    ):
        if re.fullmatch(pattern, interface):
            return label
    return 'Network interface'


def link_families(output):
    flags = re.search(r'^[^\n]+flags=[^<\n]*<([^>\n]+)>', output)
    if not flags or 'UP' not in flags[1].split(','):
        return []
    media = re.search(r'^\s+status:\s*([^\n]+)', output, re.MULTILINE)
    if media and media[1].strip().lower() in ('no carrier', 'inactive', 'down', 'disconnected'):
        return []
    families = set()
    for address, options in re.findall(r'^\s+inet6?\s+(\S+)([^\n]*)', output, re.MULTILINE):
        if re.search(r'\b(?:tentative|duplicated|detached)\b', options):
            continue
        try:
            ip = ipaddress.ip_address(address.split('%', 1)[0])
        except ValueError:
            continue
        if not (ip.is_unspecified or ip.is_loopback or ip.is_link_local or ip.is_multicast):
            families.add(ip.version)
    return sorted(families)


def read_link(interface, profile):
    link = {'interface': interface, 'sampledAt': int(time.time()), 'state': 'unassigned', 'defaultFamilies': []}
    if not interface:
        return link
    link['transport'] = link_transport(interface, profile)
    if link['transport'] == 'PPP over USB serial' and profile is not None:
        link['dataPort'] = ', '.join(profile_ports(profile))
        link['apn'] = (profile.findtext('apn') or '').strip()
    try:
        adapter = subprocess.run(['/sbin/ifconfig', interface], text=True, capture_output=True, timeout=2)
        families = link_families(adapter.stdout) if adapter.returncode == 0 else []
        if not families:
            link['state'] = 'offline'
            return link
        default_exists = False
        for version in families:
            family = '-inet' if version == 4 else '-inet6'
            route = subprocess.run(['/sbin/route', '-n', 'get', family, 'default'],
                                   text=True, capture_output=True, timeout=2)
            if route.returncode == 0:
                default_exists = True
                if re.search(rf'^\s*interface:\s*{re.escape(interface)}\s*$', route.stdout, re.MULTILINE):
                    link['defaultFamilies'].append(version)
        link['state'] = 'active' if link['defaultFamilies'] else 'standby' if default_exists else 'connected'
    except (OSError, subprocess.SubprocessError):
        link['state'] = 'unknown'
    return link


def apply_network_alias(network, settings):
    names = settings.get('network_aliases', {}).get(network.get('plmn'), {})
    reported = ' '.join(network.get('network', '').casefold().split())
    for name, display in names.items():
        if ' '.join(name.casefold().split()) == reported and isinstance(display, str) and display.strip():
            network['network'] = display.strip()
            break


def modem_ports(config, profile, settings):
    configured = settings.get('at_port')
    if configured:
        devices = []
    else:
        try:
            inventory = subprocess.run(['/sbin/sysctl', 'dev.u3g'], capture_output=True, text=True, timeout=2)
        except (OSError, subprocess.SubprocessError):
            return (), set(), 'noPort'
        devices = usb_serial_devices(inventory.stdout.splitlines())
    candidates = at_candidates(configured, profile_ports(profile) if profile is not None else (), devices)
    reserved = {port for item in config.findall('./ppps/ppp') for port in profile_ports(item)
                if port.startswith('/dev/')}
    return candidates, reserved, 'selectPort' if devices else 'noPort'


def find_modem_port(config, profile, settings, read):
    candidates, reserved, issue = modem_ports(config, profile, settings)
    if candidates:
        issue = ''
    for port in candidates:
        if port in reserved:
            issue = issue or 'reservedPort'
            continue
        try:
            return read(port, reserved), ''
        except PortError as error:
            issue = issue or error.code
        except FileNotFoundError:
            issue = issue or 'missingPort'
        except (OSError, RuntimeError, subprocess.SubprocessError, csv.Error):
            issue = issue or 'noResponse'
    return None, issue


def modem_snapshot(config, profile, settings):
    return find_modem_port(config, profile, settings, read_modem)


def router_link():
    settings = read_settings()
    config = ET.parse(OPNSENSE_CONFIG)
    assignment, profile = cellular_assignment(config, settings.get('interface'))
    link = {**read_link(assignment['interface'], profile), **assignment}
    return settings, config, profile, link


def preflight():
    try:
        settings, config, profile, link = router_link()
    except SettingsError as error:
        return {'ready': False, 'issue': 'settings', 'message': str(error)}
    except (OSError, ET.ParseError):
        return {'ready': False, 'issue': 'config', 'message': 'Unable to read the OPNsense configuration'}

    def available(port, reserved):
        check_port(port, reserved)
        return port

    port, issue = find_modem_port(config, profile, settings, available)
    return {
        'ready': bool(port and link['interface']),
        'wan': {key: link[key] for key in ('logicalInterface', 'interface', 'transport', 'state', 'interfaceIssue')
                if key in link},
        'at': {'port': port, 'source': 'configured' if settings.get('at_port') else 'automatic', 'issue': issue},
    }


def read_status():
    settings, config, profile, link = router_link()
    snapshot, issue = modem_snapshot(config, profile, settings)
    if snapshot is None:
        return {**read_cache(), 'link': link, 'wan': link['state'], 'refreshFailed': True, 'modemIssue': issue}
    cells, carrier_lines, network, modem, sim, registration, antennas = snapshot
    apply_network_alias(network, settings)
    extra = secondary_carriers(carrier_lines)
    for cell in cells:
        key = (cell['radio'].startswith('5G'), cell['channel'], cell['pci'])
        carrier = extra.pop(key, None)
        if carrier and carrier['state']:
            cell['carrierState'] = carrier['state']

    other = []
    for (is_nr, _, _), carrier in extra.items():
        if carrier['state'] == 'active':
            technology = '5G' if is_nr else 'LTE'
            cells.append({
                'radio': f"{technology} {carrier['band']}",
                'role': 'secondary',
                'carrierState': 'active',
                'channel': carrier['channel'],
                'pci': carrier['pci'],
                'downlinkMhz': carrier.get('downlinkMhz'),
                'rsrp': carrier.get('rsrp'),
                'rsrq': carrier.get('rsrq'),
                'sinr': carrier.get('sinr'),
            })
        else:
            other.append(carrier)
    return {
        'ok': True,
        'sampledAt': int(time.time()),
        **network,
        'modem': modem,
        'wan': link['state'],
        'link': link,
        'cells': cells,
        'otherCarriers': other,
        'registration': registration,
        'sim': sim,
        'antennaRsrp': antennas,
    }


def read_cache():
    try:
        snapshot = json.loads(CACHE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        snapshot = None
    return snapshot if isinstance(snapshot, dict) else {'ok': False}


def cached_status():
    snapshot = read_cache()
    try:
        with open(LOCK, 'rb') as lock:
            fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        snapshot['collecting'] = True
    except FileNotFoundError:
        pass
    return snapshot


def opnsense_version():
    try:
        version = subprocess.run(['/usr/local/sbin/opnsense-version', '-v'], capture_output=True,
                                 text=True, check=True, timeout=2).stdout.strip()
        if re.fullmatch(r'[0-9][A-Za-z0-9.\-]{0,31}', version):
            return version
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def collect_status():
    fd = os.open(LOCK, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return cached_status()

        try:
            snapshot = read_status()
        except SettingsError:
            snapshot = {**read_cache(), 'refreshFailed': True, 'modemIssue': 'settings'}
        except (OSError, RuntimeError, subprocess.SubprocessError, ET.ParseError, csv.Error):
            snapshot = {**read_cache(), 'refreshFailed': True}
        version = opnsense_version()
        if version:
            snapshot['opnsenseVersion'] = version

        outfile = tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=CACHE.parent, delete=False)
        scratch = Path(outfile.name)
        try:
            with outfile:
                json.dump(snapshot, outfile)
            scratch.replace(CACHE)
        finally:
            scratch.unlink(missing_ok=True)
        return snapshot


if __name__ == '__main__':
    if sys.argv[1:] == ['--collect']:
        collect_status()
    elif sys.argv[1:] == ['--preflight']:
        report = preflight()
        print(json.dumps(report, indent=2))
        sys.exit(0 if report['ready'] else 1)
    elif sys.argv[1:]:
        sys.exit(f'Usage: {sys.argv[0]} [--collect | --preflight]')
    else:
        print(json.dumps(cached_status()))
