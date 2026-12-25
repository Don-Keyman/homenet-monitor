// The made-up router answer the router tests share. Test code only; nothing here is real.
// What a GT-BE98 Pro on current stock firmware answers, with made-up devices.
export const ANSWER = {
  get_clientlist: {
    '02:5E:10:00:00:A1': { name: 'Living-Room-TV', nickName: 'Den TV', ip: '192.168.50.21', mac: '02:5E:10:00:00:A1', vendor: 'Made Up Displays', isWL: '2', isGN: '', isOnline: '1', rssi: '-52', curTx: '1729', curRx: '865.5', wlConnectTime: '01:02:03', mlo: '1' },
    '06:3A:C4:00:00:B2': { name: '', nickName: '', ip: '192.168.50.34', isWL: '1', isGN: '1', isOnline: '1', rssi: '-71', curTx: '', curRx: '' },
    '02:5E:10:00:00:C3': { name: 'office-printer', nickName: '', ip: '192.168.50.40<b>', isWL: '0', isOnline: '1', rssi: '0', curTx: '1000' },
    'not-a-mac': { name: 'junk' }, maclist: ['02:5E:10:00:00:A1'], ClientAPILevel: '5',
  },
  cpu_usage: { cpu1_total: '1000', cpu1_usage: '100' }, memory_usage: { mem_total: '2000', mem_used: '1100' },
  netdev: { INTERNET_rx: '0x3b9aca00', INTERNET_tx: '0x5f5e100', WIRED_rx: '0x100', WIRED_tx: '0x200', WIRELESS0_rx: '0x1000', WIRELESS0_tx: '0x2000', WIRELESS3_rx: '0x10', WIRELESS3_tx: '0x20', BRIDGE_rx: 'zz', ODD_rx: '0x1' },
  wan0_state_t: '2', productid: 'GT-BE98_PRO', firmver: '3.0.0.6', buildno: '102', extendno: '00000-made-up',
  wl0_nband: '1', wl0_ifname: 'wl0', wl1_nband: '4', wl1_ifname: 'wl1', wl2_nband: '4', wl2_ifname: 'wl2', wl3_nband: '2', wl3_ifname: 'wl3; reboot',
  uptime: 'Thu, 10 Dec 2026 12:00:00 -0600(1036800 secs since boot)',
};
