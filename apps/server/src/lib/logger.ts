import winston from 'winston';

/**
 * When each error was logged, newest last, for the admin Health tab
 * (services/serverHealth.ts): errors in the last minute and hour. Capped, so it
 * never grows without end.
 */
export const errorTimes: number[] = [];
const ERROR_TIMES_MAX = 5000;

const countErrors = winston.format((info) => {
  if (info.level === 'error') {
    errorTimes.push(Date.now());
    if (errorTimes.length > ERROR_TIMES_MAX) errorTimes.splice(0, errorTimes.length - ERROR_TIMES_MAX);
  }
  return info;
});

export const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    countErrors(),
    winston.format.timestamp(),
    winston.format.printf(({ timestamp, level, message }) => {
      return `[${timestamp}] ${level}: ${message}`;
    })
  ),
  transports: [new winston.transports.Console()],
});
