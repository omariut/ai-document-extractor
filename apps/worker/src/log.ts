// One JSON line per event, so `docker compose logs worker` stays greppable.
export interface Logger {
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

const line = (level: string, msg: string, data?: Record<string, unknown>) =>
  JSON.stringify({ time: new Date().toISOString(), level, msg, ...data });

export const jsonLogger: Logger = {
  info: (msg, data) => console.log(line("info", msg, data)),
  warn: (msg, data) => console.warn(line("warn", msg, data)),
  error: (msg, data) => console.error(line("error", msg, data)),
};

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };
