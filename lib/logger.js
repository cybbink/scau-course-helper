/* 简易日志封装（content & background 通用） */
(function (global) {
  const PREFIX = "[CourseHelper]";
  const Logger = {
    info: (...a) => console.log(PREFIX, ...a),
    warn: (...a) => console.warn(PREFIX, ...a),
    error: (...a) => console.error(PREFIX, ...a),
    debug: (...a) => console.debug(PREFIX, ...a),
  };
  global.CHLogger = Logger;
})(typeof window !== "undefined" ? window : self);
