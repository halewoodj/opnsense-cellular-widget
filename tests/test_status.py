import importlib.util
import os
import stat
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


source = Path(__file__).resolve().parents[1] / 'root/usr/local/opnsense/scripts/cellular-widget/read_status.py'
spec = importlib.util.spec_from_file_location('cellular_status', source)
widget = importlib.util.module_from_spec(spec)
spec.loader.exec_module(widget)

PPP_PROFILE = '''
    <ppps><ppp><type>ppp</type><if>ppp7</if><ports>/dev/cuaU7.2</ports>
    <apn>internet.example</apn></ppp></ppps>
'''


def config(interface, *, descr='CELLULAR', profiles=PPP_PROFILE):
    return ET.fromstring(f'''
        <opnsense><interfaces><wan><if>ix0</if><descr>WAN</descr></wan>
        <opt7><if>{interface}</if><descr>{descr}</descr></opt7></interfaces>{profiles}</opnsense>
    ''')


def yes(stdout):
    return SimpleNamespace(returncode=0, stdout=stdout)


def no():
    return SimpleNamespace(returncode=1, stdout='')


class AssignmentTests(unittest.TestCase):
    def test_tracks_the_same_assignment_through_switch_and_rollback(self):
        for interface in ('ppp7', 'ue1', 'umb1', 'ppp7'):
            assigned, profile = widget.cellular_assignment(config(interface), 'opt7')
            self.assertEqual(assigned, {'interface': interface, 'logicalInterface': 'opt7'})
            self.assertEqual(profile is not None, interface == 'ppp7')

    def test_recognises_one_assignment_without_overriding_a_usb_nic(self):
        assigned, _ = widget.cellular_assignment(config('ue1', descr='Travel 5G'), None)
        self.assertEqual(assigned['interface'], 'ue1')
        missing = ({'interface': '', 'interfaceIssue': 'missingInterface'}, None)
        self.assertEqual(widget.cellular_assignment(config('ue1', descr='USB office LAN'), None), missing)
        self.assertEqual(widget.cellular_assignment(config('umb1', descr='Backup'), None)[0]['interface'], 'umb1')
        self.assertEqual(widget.cellular_assignment(config('ppp7', descr='Backup'), None)[0]['interface'], 'ppp7')
        self.assertEqual(widget.cellular_assignment(config('ue1'), 'opt8'), missing)

    def test_refuses_to_guess_with_multiple_cellular_assignments(self):
        tree = config('ue1')
        tree.find('interfaces').append(ET.fromstring('<opt8><if>umb1</if><descr>5G</descr></opt8>'))
        self.assertEqual(widget.cellular_assignment(tree, None), ({'interface': '', 'interfaceIssue': 'selectInterface'}, None))
        self.assertEqual(widget.cellular_assignment(tree, 'opt8')[0]['interface'], 'umb1')


class DataLinkTests(unittest.TestCase):
    def test_live_interface_and_default_routes(self):
        for interface, expected in (
            ('ppp7', 'PPP over USB serial'), ('ue1', 'USB Ethernet'), ('umb1', 'MBIM'),
            ('rmnet0', 'QMI (RmNet)'), ('wwan0', 'Mobile broadband'),
            ('urndis0', 'USB Ethernet'), ('cdce0', 'USB Ethernet'), ('igc2', 'Network interface'),
        ):
            with self.subTest(interface=interface):
                assigned, profile = widget.cellular_assignment(config(interface), 'opt7')
                live = f'{interface}: flags=8843<UP,BROADCAST,RUNNING> metric 0 mtu 1500\n' \
                    '    inet 192.0.2.22 netmask 0xffffff00\n'
                with patch.object(widget.subprocess, 'run', side_effect=[yes(live), yes(f'interface: {interface}')]) as call:
                    link = widget.read_link(assigned['interface'], profile)
                self.assertEqual(link['state'], 'active')
                self.assertEqual(link['defaultFamilies'], [4])
                self.assertEqual(link['transport'], expected)
                self.assertEqual(link.get('dataPort'), '/dev/cuaU7.2' if interface == 'ppp7' else None)
                self.assertEqual(link.get('apn'), 'internet.example' if interface == 'ppp7' else None)
                self.assertEqual(call.call_args_list[0].args[0], ['/sbin/ifconfig', interface])

    def test_active_only_for_the_routed_address_family(self):
        live = 'ue1: flags=8843<UP,BROADCAST,RUNNING>\n    inet 192.0.2.22\n    inet6 2001:db8::1 prefixlen 64\n'
        with patch.object(widget.subprocess, 'run', side_effect=[yes(live), yes('interface: ix0'), yes('interface: ue1')]):
            link = widget.read_link('ue1', None)
        self.assertEqual(link['state'], 'active')
        self.assertEqual(link['defaultFamilies'], [6])

    def test_interface_address_and_route_states(self):
        ready = 'umb1: flags=8843<UP,RUNNING>\n    inet 192.0.2.22\n'
        for responses, expected in (
            ([yes(ready), yes('interface: ix0')], 'standby'),
            ([yes(ready), no()], 'connected'),
            ([yes(ready + '    status: no carrier\n')], 'offline'),
            ([yes(ready.replace('UP,RUNNING', 'RUNNING'))], 'offline'),
            ([no()], 'offline'),
            ([subprocess.TimeoutExpired('ifconfig', 2)], 'unknown'),
        ):
            with self.subTest(expected=expected), patch.object(widget.subprocess, 'run', side_effect=responses):
                self.assertEqual(widget.read_link('umb1', None)['state'], expected)
        self.assertEqual(widget.read_link('', None)['state'], 'unassigned')
        self.assertEqual(widget.link_families('ue1: flags=8843<UP,RUNNING>\n'
            '    inet 169.254.1.20\n    inet6 fe80::1%ue1\n    inet6 2001:db8::1 tentative\n'), [])


class SerialSafetyTests(unittest.TestCase):
    def test_only_unambiguous_four_port_quectel_layouts_are_autodetected(self):
        info = '''
dev.u3g.0.ttyname: U7
dev.u3g.0.ttyports: 4
dev.u3g.0.%desc: Quectel RM502Q-AE
dev.u3g.1.ttyname: U8
dev.u3g.1.ttyports: 3
dev.u3g.1.%desc: Quectel RM520N-GL
dev.u3g.2.ttyname: U9
dev.u3g.2.ttyports: 4
dev.u3g.2.%desc: Other vendor modem
'''
        devices = widget.usb_serial_devices(info.splitlines())
        self.assertEqual(devices, ['/dev/cuaU7'])
        self.assertEqual(widget.at_candidates(None, (), devices), ('/dev/cuaU7.3', '/dev/cuaU7.2'))
        self.assertEqual(widget.at_candidates(None, (), devices + ['/dev/cuaU9']), ())
        self.assertEqual(widget.at_candidates(None, ('/dev/cuaU9.2',), devices + ['/dev/cuaU9']),
                         ('/dev/cuaU9.3', '/dev/cuaU9.2'))
        self.assertEqual(widget.at_candidates('/dev/cuaU6.1', (), devices), ('/dev/cuaU6.1',))

    def test_refuses_ppp_alias_and_busy_port(self):
        char = SimpleNamespace(st_mode=stat.S_IFCHR, st_rdev=51)
        with patch.object(widget.os, 'stat', return_value=char):
            with self.assertRaisesRegex(RuntimeError, 'reserved'):
                widget.check_port('/dev/cuaU7.2', ['/dev/cuaU7.2'])
            with self.assertRaisesRegex(RuntimeError, 'shares a device'):
                widget.check_port('/dev/cuaU7.3', ['/dev/cuaU7.2'])
            with patch.object(widget.subprocess, 'run', return_value=yes('header\nmpd held port\n')):
                with self.assertRaisesRegex(RuntimeError, 'already open'):
                    widget.check_port('/dev/cuaU7.3', [])

    def test_tries_the_other_idle_at_port_and_keeps_all_ppp_ports_reserved(self):
        info = 'dev.u3g.0.%desc: Quectel RM502Q-AE\ndev.u3g.0.ttyname: U7\ndev.u3g.0.ttyports: 4\n'
        with patch.object(widget.subprocess, 'run', return_value=yes(info)), patch.object(
            widget, 'read_modem', side_effect=[RuntimeError('busy'), 'radio data']
        ) as modem:
            self.assertEqual(widget.modem_snapshot(config('ue1', profiles=''), None, {}), ('radio data', ''))
        self.assertEqual(modem.call_args_list[1].args, ('/dev/cuaU7.2', set()))
        with patch.object(widget.subprocess, 'run', return_value=yes(info)), patch.object(
            widget, 'read_modem', side_effect=widget.PortError('busyPort', 'busy')
        ) as modem:
            self.assertEqual(widget.modem_snapshot(config('ue1'), None, {}), (None, 'busyPort'))
        modem.assert_called_once_with('/dev/cuaU7.3', {'/dev/cuaU7.2'})

    def test_preflight_checks_the_port_without_opening_a_serial_session(self):
        link = {'interface': 'ue1', 'logicalInterface': 'opt7', 'transport': 'USB Ethernet',
                'state': 'standby', 'apn': 'private.example', 'dataPort': '/dev/cuaU7.2'}
        settings = {'at_port': '/dev/cuaU7.3'}
        with patch.object(widget, 'router_link', return_value=(settings, config('ue1'), None, link)), patch.object(
            widget, 'check_port'
        ) as check, patch.object(widget, 'read_modem') as modem:
            self.assertEqual(widget.preflight(), {
                'ready': True,
                'wan': {'interface': 'ue1', 'logicalInterface': 'opt7', 'transport': 'USB Ethernet', 'state': 'standby'},
                'at': {'port': '/dev/cuaU7.3', 'source': 'configured', 'issue': ''},
            })
            check.assert_called_once_with('/dev/cuaU7.3', {'/dev/cuaU7.2'})
            modem.assert_not_called()
            check.side_effect = FileNotFoundError
            self.assertEqual(widget.preflight()['at']['issue'], 'missingPort')
            self.assertFalse(widget.preflight()['ready'])
        with patch.object(widget, 'router_link', side_effect=widget.SettingsError('Invalid settings')):
            self.assertEqual(widget.preflight(), {'ready': False, 'issue': 'settings', 'message': 'Invalid settings'})


class SnapshotTests(unittest.TestCase):
    def test_telemetry_failure_keeps_live_wan_details(self):
        old = {'ok': True, 'sampledAt': 100, 'wan': 'standby', 'cells': [{'radio': 'LTE B3'}]}
        live = {'interface': 'umb1', 'state': 'active', 'sampledAt': 161, 'defaultFamilies': [4]}
        with patch.object(widget, 'read_settings', return_value={'interface': 'opt7'}), patch.object(
            widget.ET, 'parse', return_value=config('umb1')
        ), patch.object(widget, 'read_link', return_value=live), patch.object(
            widget, 'modem_snapshot', return_value=(None, 'noPort')
        ), patch.object(widget, 'read_cache', return_value=old):
            snapshot = widget.read_status()
        self.assertTrue(snapshot['refreshFailed'])
        self.assertEqual(snapshot['sampledAt'], 100)
        self.assertEqual(snapshot['link'], {**live, 'logicalInterface': 'opt7'})
        self.assertEqual(snapshot['wan'], 'active')
        self.assertEqual(snapshot['cells'][0]['radio'], 'LTE B3')

    def test_known_and_unknown_usb_modes(self):
        for code, mode in ((0, 'QMI (RmNet)'), (1, 'ECM'), (2, 'MBIM'), (3, 'RNDIS'), (5, 'NCM'), (4, 'Mode 4')):
            self.assertEqual(widget.usb_mode([f'+QCFG: "usbnet",{code}']), mode)
        self.assertIsNone(widget.usb_mode(['+QCFG: "unrelated",0']))

    def test_settings_are_optional_and_aliases_use_the_reported_name_and_plmn(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'widget.json'
            with patch.object(widget, 'SETTINGS', path):
                self.assertEqual(widget.read_settings(), {})
                path.write_text('{"interface": "opt7", "network_aliases": {"23499": {" EX ": "Example Mobile"}}}')
                settings = widget.read_settings()
                matching = {'network': 'ex', 'plmn': '23499'}
                unrelated = {'network': 'other', 'plmn': '23499'}
                widget.apply_network_alias(matching, settings)
                widget.apply_network_alias(unrelated, settings)
                self.assertEqual(matching['network'], 'Example Mobile')
                self.assertEqual(unrelated['network'], 'other')
                path.write_text('{"at_port": "/etc/passwd"}')
                with self.assertRaises(ValueError):
                    widget.read_settings()

    def test_invalid_settings_and_damaged_cache_return_a_clear_status(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            settings = root / 'widget.json'
            cache = root / 'status.json'
            settings.write_text('{bad-json')
            for damaged in ('[1, 2]', '{bad-json'):
                cache.write_text(damaged)
                with patch.multiple(widget, SETTINGS=settings, CACHE=cache, LOCK=str(root / 'lock')):
                    self.assertEqual(widget.collect_status(), {
                        'ok': False, 'refreshFailed': True, 'modemIssue': 'settings'
                    })


if __name__ == '__main__':
    unittest.main()
