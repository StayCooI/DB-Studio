import net from 'node:net';

export async function assertPortFree(port, service) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', (error) => {
      reject(new Error(error.code === 'EADDRINUSE'
        ? `Cổng ${service} ${port} đang được sử dụng. DB Studio đã dừng khởi động.`
        : `Không kiểm tra được cổng ${service} ${port} (${error.code}).`));
    });
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(resolve));
  });
}
