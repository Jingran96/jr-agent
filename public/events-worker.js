// 所有窗口共用这一条实时连接。Chrome 对同一地址最多开 6 条连接，每个窗口各占一条的话，开到第 7 个就是空白页
const ports = [];
let online = null;
let ever = false; // 连上过。从没连上时窗口会退回自己连，有些环境不让这种后台线程联网

const send = (msg) => {
  for (const port of ports) port.postMessage(msg);
};
const setOnline = (ok) => {
  online = ok;
  ever ||= ok;
  send({ online, ever });
};

const source = new EventSource('/api/stream');
source.onopen = () => setOnline(true);
source.onerror = () => setOnline(false);
source.onmessage = (m) => send({ message: m.data });

onconnect = ({ ports: [port] }) => {
  ports.push(port);
  if (online !== null) port.postMessage({ online, ever });
};
