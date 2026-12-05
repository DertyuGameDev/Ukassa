export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function requireInput(condition, message = 'Проверьте параметры запроса.') {
  if (!condition) throw new AppError(400, 'invalid_input', message);
}
