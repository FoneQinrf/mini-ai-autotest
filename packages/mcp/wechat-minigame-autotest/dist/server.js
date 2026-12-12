#!/usr/bin/env node
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};

// node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "node_modules/ws/lib/constants.js"(exports2, module2) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob) BINARY_TYPES.push("blob");
    module2.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: /* @__PURE__ */ Symbol("kIsForOnEventAttribute"),
      kListener: /* @__PURE__ */ Symbol("kListener"),
      kStatusCode: /* @__PURE__ */ Symbol("status-code"),
      kWebSocket: /* @__PURE__ */ Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "node_modules/ws/lib/buffer-util.js"(exports2, module2) {
    "use strict";
    var { websocketMask, websocketUnmask } = require("http");
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list, totalLength) {
      if (list.length === 0) return EMPTY_BUFFER;
      if (list.length === 1) return list[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask[i & 3];
      }
    }
    function _unmask(buffer, mask) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data)) return data;
      let buf;
      if (data instanceof ArrayBuffer) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module2.exports = {
      concat,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (websocketMask) {
      module2.exports.mask = function(source, mask, output, offset, length) {
        if (length < 24) _mask(source, mask, output, offset, length);
        else websocketMask(source, mask, output, offset, length);
      };
      module2.exports.unmask = function(buffer, mask) {
        if (buffer.length < 24) _unmask(buffer, mask);
        else websocketUnmask(buffer, mask);
      };
    } else if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = require("bufferutil");
        module2.exports.mask = function(source, mask, output, offset, length) {
          if (length < 48) _mask(source, mask, output, offset, length);
          else bufferUtil.mask(source, mask, output, offset, length);
        };
        module2.exports.unmask = function(buffer, mask) {
          if (buffer.length < 32) _unmask(buffer, mask);
          else bufferUtil.unmask(buffer, mask);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "node_modules/ws/lib/limiter.js"(exports2, module2) {
    "use strict";
    var kDone = /* @__PURE__ */ Symbol("kDone");
    var kRun = /* @__PURE__ */ Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency) return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module2.exports = Limiter;
  }
});

// node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "node_modules/ws/lib/permessage-deflate.js"(exports2, module2) {
    "use strict";
    var zlib = require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = /* @__PURE__ */ Symbol("permessage-deflate");
    var kTotalLength = /* @__PURE__ */ Symbol("total-length");
    var kCallback = /* @__PURE__ */ Symbol("callback");
    var kBuffers = /* @__PURE__ */ Symbol("buffers");
    var kError = /* @__PURE__ */ Symbol("error");
    var zlibLimiter;
    var PerMessageDeflate = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/reponse
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        const params = response[0];
        if (this._options.clientNoContextTakeover === false && params.client_no_context_takeover) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/reponse
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key) => {
            let value = params[key];
            if (value.length > 1) {
              throw new Error(`Parameter "${key}" must have only a single value`);
            }
            value = value[0];
            if (key === "client_max_window_bits") {
              if (value !== true) {
                const num = +value;
                if (!Number.isInteger(num) || num < 8 || num > 15) {
                  throw new TypeError(
                    `Invalid value for parameter "${key}": ${value}`
                  );
                }
                value = num;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else if (key === "server_max_window_bits") {
              const num = +value;
              if (!Number.isInteger(num) || num < 8 || num > 15) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
              value = num;
            } else if (key === "client_no_context_takeover" || key === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key}"`);
            }
            params[key] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._decompress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._compress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._inflate = zlib.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin) this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          const err = this._inflate[kError];
          if (err) {
            this._inflate.close();
            this._inflate = null;
            callback(err);
            return;
          }
          const data2 = bufferUtil.concat(
            this._inflate[kBuffers],
            this._inflate[kTotalLength]
          );
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._deflate = zlib.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module2.exports = PerMessageDeflate;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this[kError] = new RangeError("Max payload size exceeded");
      this[kError].code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      this[kError][kStatusCode] = 1009;
      this.removeListener("data", inflateOnData);
      this.reset();
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      if (this[kError]) {
        this[kCallback](this[kError]);
        return;
      }
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "node_modules/ws/lib/validation.js"(exports2, module2) {
    "use strict";
    var { isUtf8 } = require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code) {
      return code >= 1e3 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3e3 && code <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module2.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module2.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = require("utf-8-validate");
        module2.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "node_modules/ws/lib/receiver.js"(exports2, module2) {
    "use strict";
    var { Writable } = require("stream");
    var PerMessageDeflate = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._opcode === 8 && this._state == GET_INFO) return cb();
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        if (n === this._buffers[0].length) return this._buffers.shift();
        if (n < this._buffers[0].length) {
          const buf = this._buffers[0];
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + n,
            buf.length - n
          );
          return new FastBuffer(buf.buffer, buf.byteOffset, n);
        }
        const dst = Buffer.allocUnsafe(n);
        do {
          const buf = this._buffers[0];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(this._buffers.shift(), offset);
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[0] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this._loop = false;
              return;
          }
        } while (this._loop);
        if (!this._errored) cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        const buf = this.consume(2);
        if ((buf[0] & 48) !== 0) {
          const error = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate.extensionName]) {
          const error = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (!this._fragmented) {
            const error = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error);
            return;
          }
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error);
            return;
          }
        } else {
          const error = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error);
          return;
        }
        if (!this._fin && !this._fragmented) this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error);
            return;
          }
        } else if (this._masked) {
          const error = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error);
          return;
        }
        if (this._payloadLength === 126) this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127) this._state = GET_PAYLOAD_LENGTH_64;
        else this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error);
            return;
          }
        }
        if (this._masked) this._state = GET_MASK;
        else this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        this._mask = void 0;
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err) return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO) this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code = data.readUInt16BE(0);
            if (!isValidStatusCode(code)) {
              const error = this.createError(
                RangeError,
                `invalid status code ${code}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error);
              return;
            }
            this._loop = false;
            this.emit("conclude", code, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module2.exports = Receiver;
  }
});

// node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "node_modules/ws/lib/sender.js"(exports2, module2) {
    "use strict";
    var { Duplex } = require("stream");
    var { randomFillSync } = require("crypto");
    var {
      types: { isUint8Array }
    } = require("util");
    var PerMessageDeflate = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = /* @__PURE__ */ Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask;
        let merge = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask[0] = randomPool[randomPoolPointer++];
            mask[1] = randomPool[randomPoolPointer++];
            mask[2] = randomPool[randomPoolPointer++];
            mask[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask[0] | mask[1] | mask[2] | mask[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1) target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) {
          return dataLength ? [target, data] : [target];
        }
        target[1] |= 128;
        target[offset - 4] = mask[0];
        target[offset - 3] = mask[1];
        target[offset - 2] = mask[2];
        target[offset - 1] = mask[3];
        if (!dataLength) return [target];
        if (skipMasking) return [target, data];
        if (merge) {
          applyMask(data, mask, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code, data, mask, cb) {
        let buf;
        if (code === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code !== "number" || !isValidStatusCode(code)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin) this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list, cb) {
        if (list.length === 2) {
          this._socket.cork();
          this._socket.write(list[0]);
          this._socket.write(list[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list[0], cb);
        }
      }
    };
    module2.exports = Sender;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function") cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function") callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "node_modules/ws/lib/event-target.js"(exports2, module2) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = /* @__PURE__ */ Symbol("kCode");
    var kData = /* @__PURE__ */ Symbol("kData");
    var kError = /* @__PURE__ */ Symbol("kError");
    var kMessage = /* @__PURE__ */ Symbol("kMessage");
    var kReason = /* @__PURE__ */ Symbol("kReason");
    var kTarget = /* @__PURE__ */ Symbol("kTarget");
    var kType = /* @__PURE__ */ Symbol("kType");
    var kWasClean = /* @__PURE__ */ Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "close") {
          wrapper = function onClose(code, message) {
            const event = new CloseEvent("close", {
              code,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "error") {
          wrapper = function onError(error) {
            const event = new ErrorEvent("error", {
              error,
              message: error.message
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event = new Event("open");
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module2.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event);
      } else {
        listener.call(thisArg, event);
      }
    }
  }
});

// node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "node_modules/ws/lib/extension.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0) dest[name] = [elem];
      else dest[name].push(elem);
    }
    function parse(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start2 = -1;
      let code = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start2 === -1) start2 = i;
          } else if (i !== 0 && (code === 32 || code === 9)) {
            if (end === -1 && start2 !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start2 === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            const name = header.slice(start2, end);
            if (code === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start2 = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start2 === -1) start2 = i;
          } else if (code === 32 || code === 9) {
            if (end === -1 && start2 !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start2 === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            push(params, header.slice(start2, end), true);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start2 = end = -1;
          } else if (code === 61 && start2 !== -1 && end === -1) {
            paramName = header.slice(start2, i);
            start2 = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start2 === -1) start2 = i;
            else if (!mustUnescape) mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code] === 1) {
              if (start2 === -1) start2 = i;
            } else if (code === 34 && start2 !== -1) {
              inQuotes = false;
              end = i;
            } else if (code === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code] === 1) {
            if (start2 === -1) start2 = i;
          } else if (start2 !== -1 && (code === 32 || code === 9)) {
            if (end === -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start2 === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            let value = header.slice(start2, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start2 = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start2 === -1 || inQuotes || code === 32 || code === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1) end = i;
      const token = header.slice(start2, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension) => {
        let configurations = extensions[extension];
        if (!Array.isArray(configurations)) configurations = [configurations];
        return configurations.map((params) => {
          return [extension].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values)) values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module2.exports = { format, parse };
  }
});

// node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "node_modules/ws/lib/websocket.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var https = require("https");
    var http = require("http");
    var net = require("net");
    var querystring = require("querystring");
    var tls = require("tls");
    var { randomBytes, createHash } = require("crypto");
    var { Duplex, Readable } = require("stream");
    var { URL: URL2 } = require("url");
    var PerMessageDeflate = require_permessage_deflate();
    var Receiver = require_receiver();
    var Sender = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = /* @__PURE__ */ Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket = class _WebSocket extends EventEmitter {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            if (!options || options.protocols === void 0) {
              protocols = [];
            } else if (Array.isArray(options.protocols)) {
              protocols = options.protocols;
            } else {
              protocols = [options.protocols];
            }
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              if (options.protocols === void 0) {
                protocols = [];
              } else if (Array.isArray(options.protocols)) {
                protocols = options.protocols;
              } else {
                protocols = [options.protocols];
              }
            } else {
              protocols = [protocols];
            }
          }
          options = initAsClient(this, address, protocols, options);
        } else {
          this._isServer = true;
        }
        if (options.autoPong) {
          this._autoPong = true;
          this._autoPongComplete = () => autoPongComplete(this);
          this._pendingAutoPongs = 0;
          this._maxPendingAutoPongs = options.maxPendingAutoPongs | 0;
        }
        this._closeTimeout = options.closeTimeout;
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type)) return;
        this._binaryType = type;
        if (this._receiver) this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket) return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket, head, options) {
        const receiver = new Receiver({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender(socket, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket.setTimeout) socket.setTimeout(0);
        if (socket.setNoDelay) socket.setNoDelay();
        if (head.length > 0) socket.unshift(head);
        socket.on("close", socketOnClose);
        socket.on("data", socketOnData);
        socket.on("end", socketOnEnd);
        socket.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate.extensionName]) {
          this._extensions[PerMessageDeflate.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code, data) {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._sender.close(code, data, !this._isServer, (err) => {
          if (err) return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        this._readyState = _WebSocket.CLOSING;
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain) this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function") return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket.prototype.addEventListener = addEventListener;
    WebSocket.prototype.removeEventListener = removeEventListener;
    module2.exports = WebSocket;
    function initAsClient(websocket, address, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        maxPendingAutoPongs: 60,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        protocols: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address instanceof URL2) {
        parsedUrl = address;
      } else {
        try {
          parsedUrl = new URL2(address);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address}`);
        }
      }
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        parsedUrl = new URL2(parsedUrl);
        parsedUrl.protocol = parsedUrl.protocol === "http:" ? "ws:" : "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key = randomBytes(16).toString("base64");
      const request = isSecure ? https.request : http.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        const username = querystring.unescape(parsedUrl.username);
        const password = querystring.unescape(parsedUrl.password);
        opts.auth = `${username}:${password}`;
      }
      if (isIpcUrl) {
        const i = opts.path.indexOf(":");
        if (i === -1) {
          opts.socketPath = opts.path;
          opts.path = "";
        } else {
          opts.socketPath = opts.path.slice(0, i);
          opts.path = opts.path.slice(i + 1);
        }
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key2, value] of Object.entries(headers)) {
              options.headers[key2.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost) delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        req = websocket._req = request(opts);
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted]) return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("response", (res) => {
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket, head) => {
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket.CONNECTING) return;
        req = websocket._req = null;
        const upgrade = res.headers.upgrade;
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket, "Invalid Upgrade header");
          return;
        }
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket, protError);
          return;
        }
        if (serverProt) websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          let extensions;
          try {
            extensions = parse(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          websocket._extensions[PerMessageDeflate.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
      return opts;
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket) websocket._sender._bufferedBytes += length;
        else websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeCode = code;
      if (reason.length === 0) {
        websocket._closeMessage = EMPTY_BUFFER;
      } else {
        websocket._closeMessage = Buffer.allocUnsafeSlow(reason.length);
        websocket._closeMessage.set(reason);
      }
      if (websocket._socket[kWebSocket] === void 0) return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume, websocket._socket);
      if (code === 1005) websocket.close();
      else websocket.close(code, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused) websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong && websocket.readyState === WebSocket.OPEN) {
        if (websocket._maxPendingAutoPongs > 0 && websocket._pendingAutoPongs >= websocket._maxPendingAutoPongs) {
          websocket.terminate();
        } else {
          websocket._pendingAutoPongs++;
          websocket.pong(data, !this._isServer, websocket._autoPongComplete);
        }
      }
      websocket.emit("ping", data);
    }
    function autoPongComplete(websocket) {
      websocket._pendingAutoPongs--;
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket.CLOSED) return;
      if (websocket.readyState === WebSocket.OPEN) {
        websocket._readyState = WebSocket.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket.CLOSING;
        this.destroy();
      }
    }
  }
});

// node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "node_modules/ws/lib/stream.js"(exports2, module2) {
    "use strict";
    var WebSocket = require_websocket();
    var { Duplex } = require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data)) ws.pause();
      });
      ws.once("error", function error(err) {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed) return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called) callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy) ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused) ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module2.exports = createWebSocketStream;
  }
});

// node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "node_modules/ws/lib/subprotocol.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start2 = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code = header.charCodeAt(i);
        if (end === -1 && tokenChars[code] === 1) {
          if (start2 === -1) start2 = i;
        } else if (i !== 0 && (code === 32 || code === 9)) {
          if (end === -1 && start2 !== -1) end = i;
        } else if (code === 44) {
          if (start2 === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1) end = i;
          const protocol2 = header.slice(start2, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start2 = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start2 === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start2, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module2.exports = { parse };
  }
});

// node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "node_modules/ws/lib/websocket-server.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var http = require("http");
    var { Duplex } = require("stream");
    var { createHash } = require("crypto");
    var extension = require_extension();
    var PerMessageDeflate = require_permessage_deflate();
    var subprotocol = require_subprotocol();
    var WebSocket = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer = class extends EventEmitter {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Number} [options.maxPendingAutoPongs=60] The maximum number of
       *     pending automatic pongs
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          maxPendingAutoPongs: 60,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http.createServer((req, res) => {
            const body = http.STATUS_CODES[426];
            res.writeHead(426, {
              "Content-Length": body.length,
              "Content-Type": "text/plain"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket, head) => {
              this.handleUpgrade(req, socket, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true) options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server) return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb) this.once("close", cb);
        if (this._state === CLOSING) return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path) return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket, head, cb) {
        socket.on("error", socketOnError);
        const key = req.headers["sec-websocket-key"];
        const upgrade = req.headers.upgrade;
        const version = +req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket, 405, message);
          return;
        }
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (key === void 0 || !keyRegex.test(key)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (version !== 13 && version !== 8) {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate.extensionName]);
              extensions[PerMessageDeflate.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version === 8 ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code, message, headers) => {
              if (!verified) {
                return abortHandshake(socket, code || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key,
                protocols,
                req,
                socket,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info)) return abortHandshake(socket, 401);
        }
        this.completeUpgrade(extensions, key, protocols, req, socket, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable) return socket.destroy();
        if (socket[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING) return abortHandshake(socket, 503);
        const digest = createHash("sha1").update(key + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate.extensionName]) {
          const params = extensions[PerMessageDeflate.extensionName].params;
          const value = extension.format({
            [PerMessageDeflate.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket.write(headers.concat("\r\n").join("\r\n"));
        socket.removeListener("error", socketOnError);
        ws.setSocket(socket, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module2.exports = WebSocketServer;
    function addListeners(server, map) {
      for (const event of Object.keys(map)) server.on(event, map[event]);
      return function removeListeners() {
        for (const event of Object.keys(map)) {
          server.removeListener(event, map[event]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket, code, message, headers) {
      message = message || http.STATUS_CODES[code];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket.once("finish", socket.destroy);
      socket.end(
        `HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket, code, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket, req);
      } else {
        abortHandshake(socket, code, message, headers);
      }
    }
  }
});

// node_modules/ws/index.js
var require_ws = __commonJS({
  "node_modules/ws/index.js"(exports2, module2) {
    "use strict";
    var createWebSocketStream = require_stream();
    var extension = require_extension();
    var PerMessageDeflate = require_permessage_deflate();
    var Receiver = require_receiver();
    var Sender = require_sender();
    var subprotocol = require_subprotocol();
    var WebSocket = require_websocket();
    var WebSocketServer = require_websocket_server();
    WebSocket.createWebSocketStream = createWebSocketStream;
    WebSocket.extension = extension;
    WebSocket.PerMessageDeflate = PerMessageDeflate;
    WebSocket.Receiver = Receiver;
    WebSocket.Sender = Sender;
    WebSocket.Server = WebSocketServer;
    WebSocket.subprotocol = subprotocol;
    WebSocket.WebSocket = WebSocket;
    WebSocket.WebSocketServer = WebSocketServer;
    module2.exports = WebSocket;
  }
});

// lib/cdp.js
var require_cdp = __commonJS({
  "lib/cdp.js"(exports2, module2) {
    var WebSocket = require_ws();
    var http = require("http");
    var path = require("path");
    var DEFAULT_MATCH = /\/gamePage\.html(?:[?#]|$)/;
    var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    function httpGetJSON(port, path2, timeoutMs = 3e3) {
      return new Promise((resolve, reject) => {
        const req = http.get({ host: "127.0.0.1", port, path: path2, timeout: timeoutMs }, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (d) => body += d);
          res.on("end", () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(new Error("CDP \u76EE\u6807\u5217\u8868\u4E0D\u662F\u5408\u6CD5 JSON: " + body.slice(0, 120)));
            }
          });
        });
        req.on("timeout", () => req.destroy(new Error("\u8FDE\u63A5 CDP \u7AEF\u53E3 " + port + " \u8D85\u65F6")));
        req.on("error", reject);
      });
    }
    async function listTargets(port = 9222) {
      return httpGetJSON(port, "/json/list");
    }
    function projectWindows(targets, projectRoot) {
      const root = path.resolve(projectRoot);
      return targets.filter((t) => {
        const p = t.type === "page" ? parseProjectPath(t.url || "") : null;
        return p && path.resolve(p) === root;
      });
    }
    async function closeProjectWindows(projectRoot, { port = 9222, timeoutMs = 5e3 } = {}) {
      let closed = 0;
      const deadline = Date.now() + 3e4;
      while (Date.now() < deadline) {
        const targets = await listTargets(port).catch(() => []);
        const win = projectWindows(targets, projectRoot)[0];
        if (!win || !win.webSocketDebuggerUrl) break;
        await new Promise((resolve) => {
          const ws = new WebSocket(win.webSocketDebuggerUrl, { perMessageDeflate: false });
          const done = () => {
            try {
              ws.close();
            } catch (e) {
            }
            resolve();
          };
          const timer = setTimeout(done, timeoutMs);
          ws.once("open", () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(() => { setTimeout(() => window.close(), 10); return true })()", returnByValue: true } })));
          ws.on("message", (raw) => {
            let msg = null;
            try {
              msg = JSON.parse(raw.toString());
            } catch (e) {
              return;
            }
            if (!msg.id) return;
            closed += 1;
            clearTimeout(timer);
            done();
          });
          ws.once("error", () => {
            clearTimeout(timer);
            done();
          });
        });
        await sleep(1500);
      }
      return closed;
    }
    function parseProjectPath(url) {
      const m = /electron-project\.html\?.*projectpath=([^&]+)/.exec(url || "");
      if (!m) return null;
      try {
        const p = decodeURIComponent(m[1]);
        if (p && p.startsWith("/")) return p;
      } catch (e) {
      }
      return null;
    }
    function findProjectPath(targets, gamePageUrl) {
      const parse = parseProjectPath;
      const session = gamePageUrl ? (/\/game\/s(\d+)\//.exec(gamePageUrl) || [])[1] : null;
      if (session != null) {
        for (const t of targets) {
          const url = t.url || "";
          const sid = (/[?&](?:devid|winId)=s(\d+)\b/.exec(url) || [])[1];
          if (sid === session) {
            const p = parse(url);
            if (p) return p;
          }
        }
      }
      for (const t of targets) {
        const p = parse(t.url || "");
        if (p) return p;
      }
      return null;
    }
    var CdpClient = class _CdpClient {
      constructor(ws, target, port, opts = {}) {
        this.ws = ws;
        this.target = target;
        this.port = port;
        this.seq = 0;
        this.pending = /* @__PURE__ */ new Map();
        this.listeners = /* @__PURE__ */ new Map();
        this.contexts = /* @__PURE__ */ new Map();
        this.currentContextId = null;
        this.closed = false;
        this.contextExpr = opts.contextExpr || null;
        this.contextDiagnostics = null;
        ws.on("message", (raw) => this._onMessage(raw));
        ws.on("close", () => {
          this.closed = true;
          for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error("CDP \u8FDE\u63A5\u5DF2\u5173\u95ED"));
          }
          this.pending.clear();
        });
        ws.on("error", (e) => this.emit("transportError", e));
      }
      // 传入 projectRoot 时只附着该工程的渲染页：多个工程窗口同时打开时，「第一个渲染页」可能是别的游戏，
      // 工程重启期间（本工程的窗口还没出现）尤其容易附着到别的游戏上。找不到该工程的窗口时直接报错，不回退到别的游戏
      static async attach({ port = 9222, match = DEFAULT_MATCH, timeoutMs = 8e3, contextExpr = null, projectRoot = null } = {}) {
        const targets = await listTargets(port);
        let target = null;
        if (projectRoot) {
          const root = path.resolve(projectRoot);
          const sessions = /* @__PURE__ */ new Set();
          for (const t of targets) {
            const url = t.url || "";
            const p = parseProjectPath(url);
            const sid = (/[?&](?:devid|winId)=s(\d+)\b/.exec(url) || [])[1];
            if (p && path.resolve(p) === root && sid != null) sessions.add(sid);
          }
          target = targets.find(
            (t) => t.webSocketDebuggerUrl && match.test(t.url || "") && sessions.has((/\/game\/s(\d+)\//.exec(t.url) || [])[1])
          );
          if (!target) {
            throw new Error(`\u5DE5\u7A0B ${root} \u7684\u5C0F\u6E38\u620F\u6E32\u67D3\u9875\u8FD8\u6CA1\u6709\u51FA\u73B0\uFF1A\u5DE5\u7A0B\u7A97\u53E3\u53EF\u80FD\u5C1A\u672A\u6253\u5F00\uFF0C\u6216\u6E38\u620F\u8FD8\u5728\u542F\u52A8`);
          }
        } else {
          target = targets.find((t) => t.webSocketDebuggerUrl && match.test(t.url || ""));
        }
        if (!target) {
          const brief = targets.map((t) => `${t.type} ${t.url}`).join("\n  ");
          throw new Error(
            `\u672A\u627E\u5230\u5C0F\u6E38\u620F\u6E32\u67D3\u9875\u3002\u8BF7\u786E\u8BA4\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u5DF2\u7528 --remote-debugging-port=${port} \u542F\u52A8\u5E76\u6253\u5F00\u5DE5\u7A0B\u3002\u5F53\u524D\u76EE\u6807:
  ` + brief
          );
        }
        const ws = new WebSocket(target.webSocketDebuggerUrl, {
          perMessageDeflate: false,
          maxPayload: 128 * 1024 * 1024
        });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("\u8FDE\u63A5 CDP WebSocket \u8D85\u65F6")), timeoutMs);
          ws.once("open", () => {
            clearTimeout(timer);
            resolve();
          });
          ws.once("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
        });
        const projectPath = findProjectPath(targets, target.url);
        const client = new _CdpClient(ws, target, port, { contextExpr });
        client.projectPath = projectPath;
        return client;
      }
      on(event, fn) {
        if (!this.listeners.has(event)) this.listeners.set(event, /* @__PURE__ */ new Set());
        this.listeners.get(event).add(fn);
        return () => this.listeners.get(event) && this.listeners.get(event).delete(fn);
      }
      emit(event, payload) {
        const set = this.listeners.get(event);
        if (!set) return;
        for (const fn of set) {
          try {
            fn(payload);
          } catch (e) {
          }
        }
      }
      _onMessage(raw) {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch (e) {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || "CDP \u8C03\u7528\u5931\u8D25: " + p.method));
          else p.resolve(msg.result);
          return;
        }
        const method = msg.method;
        if (!method) return;
        const params = msg.params || {};
        if (method === "Runtime.executionContextCreated") {
          this.contexts.set(params.context.id, params.context);
        } else if (method === "Runtime.executionContextDestroyed") {
          const id = params.executionContextId;
          this.contexts.delete(id);
          if (this.currentContextId === id) this.currentContextId = null;
        } else if (method === "Runtime.executionContextsCleared") {
          this.contexts.clear();
          this.currentContextId = null;
        }
        this.emit(method, params);
        if (method === "Runtime.exceptionThrown") {
          this.emit("exception", params.exceptionDetails || {});
        } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
          this.emit("consoleError", params);
        } else if (method === "Log.entryAdded" && params.entry && params.entry.level === "error") {
          this.emit("consoleError", params.entry);
        }
      }
      // ---------- 基础调用 ----------
      send(method, params = {}, timeoutMs = 1e4) {
        if (this.closed) return Promise.reject(new Error("CDP \u8FDE\u63A5\u5DF2\u5173\u95ED"));
        return new Promise((resolve, reject) => {
          const id = ++this.seq;
          const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error("CDP \u8C03\u7528\u8D85\u65F6: " + method));
          }, timeoutMs);
          this.pending.set(id, { resolve, reject, timer, method });
          this.ws.send(JSON.stringify({ id, method, params }), (err) => {
            if (err) {
              this.pending.delete(id);
              clearTimeout(timer);
              reject(err);
            }
          });
        });
      }
      async init({ contextTimeoutMs = 1e4, contextExpr = null } = {}) {
        if (contextExpr) this.contextExpr = contextExpr;
        await this.send("Page.enable");
        await this.send("Runtime.enable");
        try {
          await this.send("Log.enable");
        } catch (e) {
        }
        try {
          await this.send("Page.bringToFront", {}, 3e3);
          await this.send("Emulation.setFocusEmulationEnabled", { enabled: true }, 3e3);
        } catch (e) {
        }
        await this.waitGameContext(contextTimeoutMs);
        return this;
      }
      // ---------- 执行上下文 ----------
      async _evalRaw(expression, contextId) {
        const params = { expression, returnByValue: true, awaitPromise: false };
        if (contextId != null) params.contextId = contextId;
        const r = await this.send("Runtime.evaluate", params, 8e3);
        if (r && r.exceptionDetails) {
          const d = r.exceptionDetails;
          const text = d.exception && d.exception.description || d.text || "\u9875\u9762\u6C42\u503C\u629B\u5F02\u5E38";
          throw new Error(text);
        }
        return r && r.result ? r.result.value : void 0;
      }
      // 给执行上下文打分：真正的小游戏逻辑上下文里才有 databus / canvas / __main / 渲染循环，
      // 页面默认上下文虽然也有 GameGlobal（适配层网关），但读不到游戏状态，必须排除。
      // 同时兼容主流引擎全局变量（cc / Laya / egret / PIXI / BABYLON / Phaser / THREE），
      // 让没有 databus 的游戏也能选中正确的上下文。
      static CONTEXT_SCORE_EXPR = `(() => {
    var G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
    var s = 0
    if (G) {
      s += 1
      if (G.databus) s += 8
      if (G.canvas) s += 4
      if (G.__main) s += 2
      if (G.__autoTestProbe || G.__autoTestRender) s += 2
      // \u5F00\u53D1\u8005\u5DE5\u5177\u4F1A\u7ED9\u6BCF\u4E2A\u6E38\u620F\u9875\u6CE8\u5165\u4E00\u4EFD\u4E0D\u5B8C\u6574\u7684\u5168\u5C40 PIXI\uFF0C\u6240\u4EE5\u5F15\u64CE\u53EA\u770B\u6302\u5728 GameGlobal \u4E0A\u7684\u90A3\u4E00\u4EFD
      var engines = ['cc', 'Laya', 'egret', 'BABYLON', 'Phaser', 'THREE']
      for (var i = 0; i < engines.length; i++) {
        try { if (G[engines[i]]) { s += 3; break } } catch (e) {}
      }
      try { if (G.PIXI && G.PIXI.Application) s += 3 } catch (e) {}
      // \u6E38\u620F\u4EE3\u7801\u628A\u5E94\u7528\u5B9E\u4F8B\uFF08\u5E26 stage \u4E0E renderer\uFF09\u6302\u5728\u5168\u5C40\u4E0A\uFF0C\u8BF4\u660E\u6E38\u620F\u4EE3\u7801\u5728\u8FD9\u4E2A\u4E0A\u4E0B\u6587\u91CC\u6267\u884C\u8FC7
      try {
        var keys = Object.keys(G)
        if (keys.length < 500) {
          for (var k = 0; k < keys.length; k++) {
            var v = G[keys[k]]
            if (v && typeof v === 'object' && v.stage && v.renderer) { s += 6; break }
          }
        }
      } catch (e) {}
    }
    try {
      if (typeof wx !== 'undefined' && typeof wx.createCanvas === 'function') s += 1
      if (typeof document !== 'undefined' && document.getElementsByTagName) {
        var cs = document.getElementsByTagName('canvas')
        if (cs && cs.length) s += 2
      }
    } catch (e) {}
    return s
  })()`;
      async _scoreContext(contextId) {
        try {
          const v = await this._evalRaw(this.contextExpr || _CdpClient.CONTEXT_SCORE_EXPR, contextId);
          if (typeof v === "number") return v;
          if (v === true) return 1;
          if (v && typeof v.score === "number") return v.score;
          return 0;
        } catch (e) {
          return 0;
        }
      }
      // 在所有执行上下文里选分数最高的作为游戏上下文，并保留候选诊断信息
      async _probeGameContext() {
        const candidates = [null, ...this.contexts.keys()];
        const scores = [];
        let best = { id: null, score: 0 };
        for (const id of candidates) {
          const score = await this._scoreContext(id);
          scores.push({ id, score });
          if (score > best.score) best = { id, score };
        }
        this.contextDiagnostics = {
          chosen: { contextId: best.id, score: best.score },
          candidates: scores,
          custom: !!this.contextExpr
        };
        if (best.score <= 0) return false;
        this.currentContextId = best.id;
        this._contextScore = best.score;
        return true;
      }
      // 供 attach 诊断返回：当前选中上下文、候选分数与是否使用自定义表达式
      contextInfo() {
        return this.contextDiagnostics || {
          chosen: { contextId: this.currentContextId, score: this._contextScore || null },
          candidates: [],
          custom: !!this.contextExpr
        };
      }
      async waitGameContext(timeoutMs = 1e4) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (await this._probeGameContext()) return this.currentContextId;
          await sleep(150);
        }
        throw new Error(
          "\u7B49\u5F85\u6E38\u620F\u4E0A\u4E0B\u6587\u8D85\u65F6\uFF1A\u672A\u627E\u5230\u53EF\u8BFB\u7684\u6E38\u620F\u6267\u884C\u4E0A\u4E0B\u6587\u3002\u786E\u8BA4\u6E38\u620F\u5DF2\u7F16\u8BD1\u8FD0\u884C\uFF1B\u82E5\u6E38\u620F\u6CA1\u6709 GameGlobal.databus/canvas\uFF0C\u53EF\u7528 wxgame_attach \u7684 contextExpr \u81EA\u5B9A\u4E49\u4E0A\u4E0B\u6587\u5224\u5B9A\u8868\u8FBE\u5F0F"
        );
      }
      async evaluate(expression, { contextId = this.currentContextId, timeoutMs = 8e3 } = {}) {
        try {
          return await this._evalRaw(expression, contextId);
        } catch (e) {
          if (/Cannot find context|Cannot find default|Execution context was destroyed/i.test(e.message)) {
            await this.waitGameContext(5e3);
            return await this._evalRaw(expression, this.currentContextId);
          }
          throw e;
        }
      }
      // ---------- 截图 ----------
      async screenshot({ clip, format = "png" } = {}) {
        const params = { format };
        if (clip) params.clip = { scale: 1, ...clip };
        const r = await this.send("Page.captureScreenshot", params, 2e4);
        if (!r || !r.data) throw new Error("\u622A\u56FE\u5931\u8D25\uFF1A\u672A\u8FD4\u56DE\u6570\u636E");
        return Buffer.from(r.data, "base64");
      }
      // ---------- 触摸注入（坐标均为页面 CSS 像素） ----------
      _point(x, y, id = 1) {
        if (!isFinite(x) || !isFinite(y)) {
          throw new Error("\u89E6\u63A7\u5750\u6807\u65E0\u6548\uFF08NaN\uFF09\uFF1A\u901A\u5E38\u7531\u89E6\u63A7\u504F\u79FB\u6821\u51C6\u5931\u8D25\u5BFC\u81F4\uFF0C\u53EF\u91CD\u65B0 wxgame_attach \u6821\u51C6");
        }
        return { x, y, id, radiusX: 2, radiusY: 2, force: 1 };
      }
      // 多点触控：points 为 [{x,y,id?}]，同时按下，用于双指缩放/多指操作
      async touch(points, { holdMs = 80 } = {}) {
        const list = (points || []).map((p, i) => this._point(p.x, p.y, p.id == null ? i + 1 : p.id));
        if (!list.length) throw new Error("touch \u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u89E6\u70B9");
        await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: list });
        await sleep(holdMs);
        await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      // 长按：按住指定时长后抬起，用于验证长按/蓄力类交互
      async longPress(x, y, { holdMs = 800 } = {}) {
        await this.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [this._point(x, y)]
        });
        await sleep(holdMs);
        await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      async tap(x, y, { holdMs = 80 } = {}) {
        await this.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [this._point(x, y)]
        });
        await sleep(holdMs);
        await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      async drag(from, to, { steps = 6, stepMs = 16 } = {}) {
        await this.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [this._point(from.x, from.y)]
        });
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          await this.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [this._point(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)]
          });
          await sleep(stepMs);
        }
        await sleep(40);
        await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      // 重载页面并等待游戏上下文重新就绪（用于验证重启恢复能力）
      async reload({ timeoutMs = 2e4 } = {}) {
        this.contexts.clear();
        this.currentContextId = null;
        await this.send("Page.reload", { ignoreCache: true }, timeoutMs).catch(() => null);
        await sleep(400);
        await this.waitGameContext(timeoutMs);
        return true;
      }
      close() {
        if (this.closed) return;
        this.closed = true;
        try {
          this.ws.close();
        } catch (e) {
        }
      }
    };
    async function waitForTarget({ port = 9222, match = DEFAULT_MATCH, timeoutMs = 12e3, intervalMs = 400 } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const targets = await listTargets(port);
          const hit = targets.find((t) => t.webSocketDebuggerUrl && match.test(t.url || ""));
          if (hit) return hit;
        } catch (e) {
        }
        await sleep(intervalMs);
      }
      return null;
    }
    module2.exports = { CdpClient, listTargets, DEFAULT_MATCH, waitForTarget, sleep, projectWindows, closeProjectWindows };
  }
});

// node_modules/pngjs/lib/chunkstream.js
var require_chunkstream = __commonJS({
  "node_modules/pngjs/lib/chunkstream.js"(exports2, module2) {
    "use strict";
    var util = require("util");
    var Stream = require("stream");
    var ChunkStream = module2.exports = function() {
      Stream.call(this);
      this._buffers = [];
      this._buffered = 0;
      this._reads = [];
      this._paused = false;
      this._encoding = "utf8";
      this.writable = true;
    };
    util.inherits(ChunkStream, Stream);
    ChunkStream.prototype.read = function(length, callback) {
      this._reads.push({
        length: Math.abs(length),
        // if length < 0 then at most this length
        allowLess: length < 0,
        func: callback
      });
      process.nextTick(
        function() {
          this._process();
          if (this._paused && this._reads && this._reads.length > 0) {
            this._paused = false;
            this.emit("drain");
          }
        }.bind(this)
      );
    };
    ChunkStream.prototype.write = function(data, encoding) {
      if (!this.writable) {
        this.emit("error", new Error("Stream not writable"));
        return false;
      }
      let dataBuffer;
      if (Buffer.isBuffer(data)) {
        dataBuffer = data;
      } else {
        dataBuffer = Buffer.from(data, encoding || this._encoding);
      }
      this._buffers.push(dataBuffer);
      this._buffered += dataBuffer.length;
      this._process();
      if (this._reads && this._reads.length === 0) {
        this._paused = true;
      }
      return this.writable && !this._paused;
    };
    ChunkStream.prototype.end = function(data, encoding) {
      if (data) {
        this.write(data, encoding);
      }
      this.writable = false;
      if (!this._buffers) {
        return;
      }
      if (this._buffers.length === 0) {
        this._end();
      } else {
        this._buffers.push(null);
        this._process();
      }
    };
    ChunkStream.prototype.destroySoon = ChunkStream.prototype.end;
    ChunkStream.prototype._end = function() {
      if (this._reads.length > 0) {
        this.emit("error", new Error("Unexpected end of input"));
      }
      this.destroy();
    };
    ChunkStream.prototype.destroy = function() {
      if (!this._buffers) {
        return;
      }
      this.writable = false;
      this._reads = null;
      this._buffers = null;
      this.emit("close");
    };
    ChunkStream.prototype._processReadAllowingLess = function(read) {
      this._reads.shift();
      let smallerBuf = this._buffers[0];
      if (smallerBuf.length > read.length) {
        this._buffered -= read.length;
        this._buffers[0] = smallerBuf.slice(read.length);
        read.func.call(this, smallerBuf.slice(0, read.length));
      } else {
        this._buffered -= smallerBuf.length;
        this._buffers.shift();
        read.func.call(this, smallerBuf);
      }
    };
    ChunkStream.prototype._processRead = function(read) {
      this._reads.shift();
      let pos = 0;
      let count = 0;
      let data = Buffer.alloc(read.length);
      while (pos < read.length) {
        let buf = this._buffers[count++];
        let len = Math.min(buf.length, read.length - pos);
        buf.copy(data, pos, 0, len);
        pos += len;
        if (len !== buf.length) {
          this._buffers[--count] = buf.slice(len);
        }
      }
      if (count > 0) {
        this._buffers.splice(0, count);
      }
      this._buffered -= read.length;
      read.func.call(this, data);
    };
    ChunkStream.prototype._process = function() {
      try {
        while (this._buffered > 0 && this._reads && this._reads.length > 0) {
          let read = this._reads[0];
          if (read.allowLess) {
            this._processReadAllowingLess(read);
          } else if (this._buffered >= read.length) {
            this._processRead(read);
          } else {
            break;
          }
        }
        if (this._buffers && !this.writable) {
          this._end();
        }
      } catch (ex) {
        this.emit("error", ex);
      }
    };
  }
});

// node_modules/pngjs/lib/interlace.js
var require_interlace = __commonJS({
  "node_modules/pngjs/lib/interlace.js"(exports2) {
    "use strict";
    var imagePasses = [
      {
        // pass 1 - 1px
        x: [0],
        y: [0]
      },
      {
        // pass 2 - 1px
        x: [4],
        y: [0]
      },
      {
        // pass 3 - 2px
        x: [0, 4],
        y: [4]
      },
      {
        // pass 4 - 4px
        x: [2, 6],
        y: [0, 4]
      },
      {
        // pass 5 - 8px
        x: [0, 2, 4, 6],
        y: [2, 6]
      },
      {
        // pass 6 - 16px
        x: [1, 3, 5, 7],
        y: [0, 2, 4, 6]
      },
      {
        // pass 7 - 32px
        x: [0, 1, 2, 3, 4, 5, 6, 7],
        y: [1, 3, 5, 7]
      }
    ];
    exports2.getImagePasses = function(width, height) {
      let images = [];
      let xLeftOver = width % 8;
      let yLeftOver = height % 8;
      let xRepeats = (width - xLeftOver) / 8;
      let yRepeats = (height - yLeftOver) / 8;
      for (let i = 0; i < imagePasses.length; i++) {
        let pass = imagePasses[i];
        let passWidth = xRepeats * pass.x.length;
        let passHeight = yRepeats * pass.y.length;
        for (let j = 0; j < pass.x.length; j++) {
          if (pass.x[j] < xLeftOver) {
            passWidth++;
          } else {
            break;
          }
        }
        for (let j = 0; j < pass.y.length; j++) {
          if (pass.y[j] < yLeftOver) {
            passHeight++;
          } else {
            break;
          }
        }
        if (passWidth > 0 && passHeight > 0) {
          images.push({ width: passWidth, height: passHeight, index: i });
        }
      }
      return images;
    };
    exports2.getInterlaceIterator = function(width) {
      return function(x, y, pass) {
        let outerXLeftOver = x % imagePasses[pass].x.length;
        let outerX = (x - outerXLeftOver) / imagePasses[pass].x.length * 8 + imagePasses[pass].x[outerXLeftOver];
        let outerYLeftOver = y % imagePasses[pass].y.length;
        let outerY = (y - outerYLeftOver) / imagePasses[pass].y.length * 8 + imagePasses[pass].y[outerYLeftOver];
        return outerX * 4 + outerY * width * 4;
      };
    };
  }
});

// node_modules/pngjs/lib/paeth-predictor.js
var require_paeth_predictor = __commonJS({
  "node_modules/pngjs/lib/paeth-predictor.js"(exports2, module2) {
    "use strict";
    module2.exports = function paethPredictor(left, above, upLeft) {
      let paeth = left + above - upLeft;
      let pLeft = Math.abs(paeth - left);
      let pAbove = Math.abs(paeth - above);
      let pUpLeft = Math.abs(paeth - upLeft);
      if (pLeft <= pAbove && pLeft <= pUpLeft) {
        return left;
      }
      if (pAbove <= pUpLeft) {
        return above;
      }
      return upLeft;
    };
  }
});

// node_modules/pngjs/lib/filter-parse.js
var require_filter_parse = __commonJS({
  "node_modules/pngjs/lib/filter-parse.js"(exports2, module2) {
    "use strict";
    var interlaceUtils = require_interlace();
    var paethPredictor = require_paeth_predictor();
    function getByteWidth(width, bpp, depth) {
      let byteWidth = width * bpp;
      if (depth !== 8) {
        byteWidth = Math.ceil(byteWidth / (8 / depth));
      }
      return byteWidth;
    }
    var Filter = module2.exports = function(bitmapInfo, dependencies) {
      let width = bitmapInfo.width;
      let height = bitmapInfo.height;
      let interlace = bitmapInfo.interlace;
      let bpp = bitmapInfo.bpp;
      let depth = bitmapInfo.depth;
      this.read = dependencies.read;
      this.write = dependencies.write;
      this.complete = dependencies.complete;
      this._imageIndex = 0;
      this._images = [];
      if (interlace) {
        let passes = interlaceUtils.getImagePasses(width, height);
        for (let i = 0; i < passes.length; i++) {
          this._images.push({
            byteWidth: getByteWidth(passes[i].width, bpp, depth),
            height: passes[i].height,
            lineIndex: 0
          });
        }
      } else {
        this._images.push({
          byteWidth: getByteWidth(width, bpp, depth),
          height,
          lineIndex: 0
        });
      }
      if (depth === 8) {
        this._xComparison = bpp;
      } else if (depth === 16) {
        this._xComparison = bpp * 2;
      } else {
        this._xComparison = 1;
      }
    };
    Filter.prototype.start = function() {
      this.read(
        this._images[this._imageIndex].byteWidth + 1,
        this._reverseFilterLine.bind(this)
      );
    };
    Filter.prototype._unFilterType1 = function(rawData, unfilteredLine, byteWidth) {
      let xComparison = this._xComparison;
      let xBiggerThan = xComparison - 1;
      for (let x = 0; x < byteWidth; x++) {
        let rawByte = rawData[1 + x];
        let f1Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
        unfilteredLine[x] = rawByte + f1Left;
      }
    };
    Filter.prototype._unFilterType2 = function(rawData, unfilteredLine, byteWidth) {
      let lastLine = this._lastLine;
      for (let x = 0; x < byteWidth; x++) {
        let rawByte = rawData[1 + x];
        let f2Up = lastLine ? lastLine[x] : 0;
        unfilteredLine[x] = rawByte + f2Up;
      }
    };
    Filter.prototype._unFilterType3 = function(rawData, unfilteredLine, byteWidth) {
      let xComparison = this._xComparison;
      let xBiggerThan = xComparison - 1;
      let lastLine = this._lastLine;
      for (let x = 0; x < byteWidth; x++) {
        let rawByte = rawData[1 + x];
        let f3Up = lastLine ? lastLine[x] : 0;
        let f3Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
        let f3Add = Math.floor((f3Left + f3Up) / 2);
        unfilteredLine[x] = rawByte + f3Add;
      }
    };
    Filter.prototype._unFilterType4 = function(rawData, unfilteredLine, byteWidth) {
      let xComparison = this._xComparison;
      let xBiggerThan = xComparison - 1;
      let lastLine = this._lastLine;
      for (let x = 0; x < byteWidth; x++) {
        let rawByte = rawData[1 + x];
        let f4Up = lastLine ? lastLine[x] : 0;
        let f4Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
        let f4UpLeft = x > xBiggerThan && lastLine ? lastLine[x - xComparison] : 0;
        let f4Add = paethPredictor(f4Left, f4Up, f4UpLeft);
        unfilteredLine[x] = rawByte + f4Add;
      }
    };
    Filter.prototype._reverseFilterLine = function(rawData) {
      let filter = rawData[0];
      let unfilteredLine;
      let currentImage = this._images[this._imageIndex];
      let byteWidth = currentImage.byteWidth;
      if (filter === 0) {
        unfilteredLine = rawData.slice(1, byteWidth + 1);
      } else {
        unfilteredLine = Buffer.alloc(byteWidth);
        switch (filter) {
          case 1:
            this._unFilterType1(rawData, unfilteredLine, byteWidth);
            break;
          case 2:
            this._unFilterType2(rawData, unfilteredLine, byteWidth);
            break;
          case 3:
            this._unFilterType3(rawData, unfilteredLine, byteWidth);
            break;
          case 4:
            this._unFilterType4(rawData, unfilteredLine, byteWidth);
            break;
          default:
            throw new Error("Unrecognised filter type - " + filter);
        }
      }
      this.write(unfilteredLine);
      currentImage.lineIndex++;
      if (currentImage.lineIndex >= currentImage.height) {
        this._lastLine = null;
        this._imageIndex++;
        currentImage = this._images[this._imageIndex];
      } else {
        this._lastLine = unfilteredLine;
      }
      if (currentImage) {
        this.read(currentImage.byteWidth + 1, this._reverseFilterLine.bind(this));
      } else {
        this._lastLine = null;
        this.complete();
      }
    };
  }
});

// node_modules/pngjs/lib/filter-parse-async.js
var require_filter_parse_async = __commonJS({
  "node_modules/pngjs/lib/filter-parse-async.js"(exports2, module2) {
    "use strict";
    var util = require("util");
    var ChunkStream = require_chunkstream();
    var Filter = require_filter_parse();
    var FilterAsync = module2.exports = function(bitmapInfo) {
      ChunkStream.call(this);
      let buffers = [];
      let that = this;
      this._filter = new Filter(bitmapInfo, {
        read: this.read.bind(this),
        write: function(buffer) {
          buffers.push(buffer);
        },
        complete: function() {
          that.emit("complete", Buffer.concat(buffers));
        }
      });
      this._filter.start();
    };
    util.inherits(FilterAsync, ChunkStream);
  }
});

// node_modules/pngjs/lib/constants.js
var require_constants2 = __commonJS({
  "node_modules/pngjs/lib/constants.js"(exports2, module2) {
    "use strict";
    module2.exports = {
      PNG_SIGNATURE: [137, 80, 78, 71, 13, 10, 26, 10],
      TYPE_IHDR: 1229472850,
      TYPE_IEND: 1229278788,
      TYPE_IDAT: 1229209940,
      TYPE_PLTE: 1347179589,
      TYPE_tRNS: 1951551059,
      // eslint-disable-line camelcase
      TYPE_gAMA: 1732332865,
      // eslint-disable-line camelcase
      // color-type bits
      COLORTYPE_GRAYSCALE: 0,
      COLORTYPE_PALETTE: 1,
      COLORTYPE_COLOR: 2,
      COLORTYPE_ALPHA: 4,
      // e.g. grayscale and alpha
      // color-type combinations
      COLORTYPE_PALETTE_COLOR: 3,
      COLORTYPE_COLOR_ALPHA: 6,
      COLORTYPE_TO_BPP_MAP: {
        0: 1,
        2: 3,
        3: 1,
        4: 2,
        6: 4
      },
      GAMMA_DIVISION: 1e5
    };
  }
});

// node_modules/pngjs/lib/crc.js
var require_crc = __commonJS({
  "node_modules/pngjs/lib/crc.js"(exports2, module2) {
    "use strict";
    var crcTable = [];
    (function() {
      for (let i = 0; i < 256; i++) {
        let currentCrc = i;
        for (let j = 0; j < 8; j++) {
          if (currentCrc & 1) {
            currentCrc = 3988292384 ^ currentCrc >>> 1;
          } else {
            currentCrc = currentCrc >>> 1;
          }
        }
        crcTable[i] = currentCrc;
      }
    })();
    var CrcCalculator = module2.exports = function() {
      this._crc = -1;
    };
    CrcCalculator.prototype.write = function(data) {
      for (let i = 0; i < data.length; i++) {
        this._crc = crcTable[(this._crc ^ data[i]) & 255] ^ this._crc >>> 8;
      }
      return true;
    };
    CrcCalculator.prototype.crc32 = function() {
      return this._crc ^ -1;
    };
    CrcCalculator.crc32 = function(buf) {
      let crc = -1;
      for (let i = 0; i < buf.length; i++) {
        crc = crcTable[(crc ^ buf[i]) & 255] ^ crc >>> 8;
      }
      return crc ^ -1;
    };
  }
});

// node_modules/pngjs/lib/parser.js
var require_parser = __commonJS({
  "node_modules/pngjs/lib/parser.js"(exports2, module2) {
    "use strict";
    var constants = require_constants2();
    var CrcCalculator = require_crc();
    var Parser = module2.exports = function(options, dependencies) {
      this._options = options;
      options.checkCRC = options.checkCRC !== false;
      this._hasIHDR = false;
      this._hasIEND = false;
      this._emittedHeadersFinished = false;
      this._palette = [];
      this._colorType = 0;
      this._chunks = {};
      this._chunks[constants.TYPE_IHDR] = this._handleIHDR.bind(this);
      this._chunks[constants.TYPE_IEND] = this._handleIEND.bind(this);
      this._chunks[constants.TYPE_IDAT] = this._handleIDAT.bind(this);
      this._chunks[constants.TYPE_PLTE] = this._handlePLTE.bind(this);
      this._chunks[constants.TYPE_tRNS] = this._handleTRNS.bind(this);
      this._chunks[constants.TYPE_gAMA] = this._handleGAMA.bind(this);
      this.read = dependencies.read;
      this.error = dependencies.error;
      this.metadata = dependencies.metadata;
      this.gamma = dependencies.gamma;
      this.transColor = dependencies.transColor;
      this.palette = dependencies.palette;
      this.parsed = dependencies.parsed;
      this.inflateData = dependencies.inflateData;
      this.finished = dependencies.finished;
      this.simpleTransparency = dependencies.simpleTransparency;
      this.headersFinished = dependencies.headersFinished || function() {
      };
    };
    Parser.prototype.start = function() {
      this.read(constants.PNG_SIGNATURE.length, this._parseSignature.bind(this));
    };
    Parser.prototype._parseSignature = function(data) {
      let signature = constants.PNG_SIGNATURE;
      for (let i = 0; i < signature.length; i++) {
        if (data[i] !== signature[i]) {
          this.error(new Error("Invalid file signature"));
          return;
        }
      }
      this.read(8, this._parseChunkBegin.bind(this));
    };
    Parser.prototype._parseChunkBegin = function(data) {
      let length = data.readUInt32BE(0);
      let type = data.readUInt32BE(4);
      let name = "";
      for (let i = 4; i < 8; i++) {
        name += String.fromCharCode(data[i]);
      }
      let ancillary = Boolean(data[4] & 32);
      if (!this._hasIHDR && type !== constants.TYPE_IHDR) {
        this.error(new Error("Expected IHDR on beggining"));
        return;
      }
      this._crc = new CrcCalculator();
      this._crc.write(Buffer.from(name));
      if (this._chunks[type]) {
        return this._chunks[type](length);
      }
      if (!ancillary) {
        this.error(new Error("Unsupported critical chunk type " + name));
        return;
      }
      this.read(length + 4, this._skipChunk.bind(this));
    };
    Parser.prototype._skipChunk = function() {
      this.read(8, this._parseChunkBegin.bind(this));
    };
    Parser.prototype._handleChunkEnd = function() {
      this.read(4, this._parseChunkEnd.bind(this));
    };
    Parser.prototype._parseChunkEnd = function(data) {
      let fileCrc = data.readInt32BE(0);
      let calcCrc = this._crc.crc32();
      if (this._options.checkCRC && calcCrc !== fileCrc) {
        this.error(new Error("Crc error - " + fileCrc + " - " + calcCrc));
        return;
      }
      if (!this._hasIEND) {
        this.read(8, this._parseChunkBegin.bind(this));
      }
    };
    Parser.prototype._handleIHDR = function(length) {
      this.read(length, this._parseIHDR.bind(this));
    };
    Parser.prototype._parseIHDR = function(data) {
      this._crc.write(data);
      let width = data.readUInt32BE(0);
      let height = data.readUInt32BE(4);
      let depth = data[8];
      let colorType = data[9];
      let compr = data[10];
      let filter = data[11];
      let interlace = data[12];
      if (depth !== 8 && depth !== 4 && depth !== 2 && depth !== 1 && depth !== 16) {
        this.error(new Error("Unsupported bit depth " + depth));
        return;
      }
      if (!(colorType in constants.COLORTYPE_TO_BPP_MAP)) {
        this.error(new Error("Unsupported color type"));
        return;
      }
      if (compr !== 0) {
        this.error(new Error("Unsupported compression method"));
        return;
      }
      if (filter !== 0) {
        this.error(new Error("Unsupported filter method"));
        return;
      }
      if (interlace !== 0 && interlace !== 1) {
        this.error(new Error("Unsupported interlace method"));
        return;
      }
      this._colorType = colorType;
      let bpp = constants.COLORTYPE_TO_BPP_MAP[this._colorType];
      this._hasIHDR = true;
      this.metadata({
        width,
        height,
        depth,
        interlace: Boolean(interlace),
        palette: Boolean(colorType & constants.COLORTYPE_PALETTE),
        color: Boolean(colorType & constants.COLORTYPE_COLOR),
        alpha: Boolean(colorType & constants.COLORTYPE_ALPHA),
        bpp,
        colorType
      });
      this._handleChunkEnd();
    };
    Parser.prototype._handlePLTE = function(length) {
      this.read(length, this._parsePLTE.bind(this));
    };
    Parser.prototype._parsePLTE = function(data) {
      this._crc.write(data);
      let entries = Math.floor(data.length / 3);
      for (let i = 0; i < entries; i++) {
        this._palette.push([data[i * 3], data[i * 3 + 1], data[i * 3 + 2], 255]);
      }
      this.palette(this._palette);
      this._handleChunkEnd();
    };
    Parser.prototype._handleTRNS = function(length) {
      this.simpleTransparency();
      this.read(length, this._parseTRNS.bind(this));
    };
    Parser.prototype._parseTRNS = function(data) {
      this._crc.write(data);
      if (this._colorType === constants.COLORTYPE_PALETTE_COLOR) {
        if (this._palette.length === 0) {
          this.error(new Error("Transparency chunk must be after palette"));
          return;
        }
        if (data.length > this._palette.length) {
          this.error(new Error("More transparent colors than palette size"));
          return;
        }
        for (let i = 0; i < data.length; i++) {
          this._palette[i][3] = data[i];
        }
        this.palette(this._palette);
      }
      if (this._colorType === constants.COLORTYPE_GRAYSCALE) {
        this.transColor([data.readUInt16BE(0)]);
      }
      if (this._colorType === constants.COLORTYPE_COLOR) {
        this.transColor([
          data.readUInt16BE(0),
          data.readUInt16BE(2),
          data.readUInt16BE(4)
        ]);
      }
      this._handleChunkEnd();
    };
    Parser.prototype._handleGAMA = function(length) {
      this.read(length, this._parseGAMA.bind(this));
    };
    Parser.prototype._parseGAMA = function(data) {
      this._crc.write(data);
      this.gamma(data.readUInt32BE(0) / constants.GAMMA_DIVISION);
      this._handleChunkEnd();
    };
    Parser.prototype._handleIDAT = function(length) {
      if (!this._emittedHeadersFinished) {
        this._emittedHeadersFinished = true;
        this.headersFinished();
      }
      this.read(-length, this._parseIDAT.bind(this, length));
    };
    Parser.prototype._parseIDAT = function(length, data) {
      this._crc.write(data);
      if (this._colorType === constants.COLORTYPE_PALETTE_COLOR && this._palette.length === 0) {
        throw new Error("Expected palette not found");
      }
      this.inflateData(data);
      let leftOverLength = length - data.length;
      if (leftOverLength > 0) {
        this._handleIDAT(leftOverLength);
      } else {
        this._handleChunkEnd();
      }
    };
    Parser.prototype._handleIEND = function(length) {
      this.read(length, this._parseIEND.bind(this));
    };
    Parser.prototype._parseIEND = function(data) {
      this._crc.write(data);
      this._hasIEND = true;
      this._handleChunkEnd();
      if (this.finished) {
        this.finished();
      }
    };
  }
});

// node_modules/pngjs/lib/bitmapper.js
var require_bitmapper = __commonJS({
  "node_modules/pngjs/lib/bitmapper.js"(exports2) {
    "use strict";
    var interlaceUtils = require_interlace();
    var pixelBppMapper = [
      // 0 - dummy entry
      function() {
      },
      // 1 - L
      // 0: 0, 1: 0, 2: 0, 3: 0xff
      function(pxData, data, pxPos, rawPos) {
        if (rawPos === data.length) {
          throw new Error("Ran out of data");
        }
        let pixel = data[rawPos];
        pxData[pxPos] = pixel;
        pxData[pxPos + 1] = pixel;
        pxData[pxPos + 2] = pixel;
        pxData[pxPos + 3] = 255;
      },
      // 2 - LA
      // 0: 0, 1: 0, 2: 0, 3: 1
      function(pxData, data, pxPos, rawPos) {
        if (rawPos + 1 >= data.length) {
          throw new Error("Ran out of data");
        }
        let pixel = data[rawPos];
        pxData[pxPos] = pixel;
        pxData[pxPos + 1] = pixel;
        pxData[pxPos + 2] = pixel;
        pxData[pxPos + 3] = data[rawPos + 1];
      },
      // 3 - RGB
      // 0: 0, 1: 1, 2: 2, 3: 0xff
      function(pxData, data, pxPos, rawPos) {
        if (rawPos + 2 >= data.length) {
          throw new Error("Ran out of data");
        }
        pxData[pxPos] = data[rawPos];
        pxData[pxPos + 1] = data[rawPos + 1];
        pxData[pxPos + 2] = data[rawPos + 2];
        pxData[pxPos + 3] = 255;
      },
      // 4 - RGBA
      // 0: 0, 1: 1, 2: 2, 3: 3
      function(pxData, data, pxPos, rawPos) {
        if (rawPos + 3 >= data.length) {
          throw new Error("Ran out of data");
        }
        pxData[pxPos] = data[rawPos];
        pxData[pxPos + 1] = data[rawPos + 1];
        pxData[pxPos + 2] = data[rawPos + 2];
        pxData[pxPos + 3] = data[rawPos + 3];
      }
    ];
    var pixelBppCustomMapper = [
      // 0 - dummy entry
      function() {
      },
      // 1 - L
      // 0: 0, 1: 0, 2: 0, 3: 0xff
      function(pxData, pixelData, pxPos, maxBit) {
        let pixel = pixelData[0];
        pxData[pxPos] = pixel;
        pxData[pxPos + 1] = pixel;
        pxData[pxPos + 2] = pixel;
        pxData[pxPos + 3] = maxBit;
      },
      // 2 - LA
      // 0: 0, 1: 0, 2: 0, 3: 1
      function(pxData, pixelData, pxPos) {
        let pixel = pixelData[0];
        pxData[pxPos] = pixel;
        pxData[pxPos + 1] = pixel;
        pxData[pxPos + 2] = pixel;
        pxData[pxPos + 3] = pixelData[1];
      },
      // 3 - RGB
      // 0: 0, 1: 1, 2: 2, 3: 0xff
      function(pxData, pixelData, pxPos, maxBit) {
        pxData[pxPos] = pixelData[0];
        pxData[pxPos + 1] = pixelData[1];
        pxData[pxPos + 2] = pixelData[2];
        pxData[pxPos + 3] = maxBit;
      },
      // 4 - RGBA
      // 0: 0, 1: 1, 2: 2, 3: 3
      function(pxData, pixelData, pxPos) {
        pxData[pxPos] = pixelData[0];
        pxData[pxPos + 1] = pixelData[1];
        pxData[pxPos + 2] = pixelData[2];
        pxData[pxPos + 3] = pixelData[3];
      }
    ];
    function bitRetriever(data, depth) {
      let leftOver = [];
      let i = 0;
      function split() {
        if (i === data.length) {
          throw new Error("Ran out of data");
        }
        let byte = data[i];
        i++;
        let byte8, byte7, byte6, byte5, byte4, byte3, byte2, byte1;
        switch (depth) {
          default:
            throw new Error("unrecognised depth");
          case 16:
            byte2 = data[i];
            i++;
            leftOver.push((byte << 8) + byte2);
            break;
          case 4:
            byte2 = byte & 15;
            byte1 = byte >> 4;
            leftOver.push(byte1, byte2);
            break;
          case 2:
            byte4 = byte & 3;
            byte3 = byte >> 2 & 3;
            byte2 = byte >> 4 & 3;
            byte1 = byte >> 6 & 3;
            leftOver.push(byte1, byte2, byte3, byte4);
            break;
          case 1:
            byte8 = byte & 1;
            byte7 = byte >> 1 & 1;
            byte6 = byte >> 2 & 1;
            byte5 = byte >> 3 & 1;
            byte4 = byte >> 4 & 1;
            byte3 = byte >> 5 & 1;
            byte2 = byte >> 6 & 1;
            byte1 = byte >> 7 & 1;
            leftOver.push(byte1, byte2, byte3, byte4, byte5, byte6, byte7, byte8);
            break;
        }
      }
      return {
        get: function(count) {
          while (leftOver.length < count) {
            split();
          }
          let returner = leftOver.slice(0, count);
          leftOver = leftOver.slice(count);
          return returner;
        },
        resetAfterLine: function() {
          leftOver.length = 0;
        },
        end: function() {
          if (i !== data.length) {
            throw new Error("extra data found");
          }
        }
      };
    }
    function mapImage8Bit(image, pxData, getPxPos, bpp, data, rawPos) {
      let imageWidth = image.width;
      let imageHeight = image.height;
      let imagePass = image.index;
      for (let y = 0; y < imageHeight; y++) {
        for (let x = 0; x < imageWidth; x++) {
          let pxPos = getPxPos(x, y, imagePass);
          pixelBppMapper[bpp](pxData, data, pxPos, rawPos);
          rawPos += bpp;
        }
      }
      return rawPos;
    }
    function mapImageCustomBit(image, pxData, getPxPos, bpp, bits, maxBit) {
      let imageWidth = image.width;
      let imageHeight = image.height;
      let imagePass = image.index;
      for (let y = 0; y < imageHeight; y++) {
        for (let x = 0; x < imageWidth; x++) {
          let pixelData = bits.get(bpp);
          let pxPos = getPxPos(x, y, imagePass);
          pixelBppCustomMapper[bpp](pxData, pixelData, pxPos, maxBit);
        }
        bits.resetAfterLine();
      }
    }
    exports2.dataToBitMap = function(data, bitmapInfo) {
      let width = bitmapInfo.width;
      let height = bitmapInfo.height;
      let depth = bitmapInfo.depth;
      let bpp = bitmapInfo.bpp;
      let interlace = bitmapInfo.interlace;
      let bits;
      if (depth !== 8) {
        bits = bitRetriever(data, depth);
      }
      let pxData;
      if (depth <= 8) {
        pxData = Buffer.alloc(width * height * 4);
      } else {
        pxData = new Uint16Array(width * height * 4);
      }
      let maxBit = Math.pow(2, depth) - 1;
      let rawPos = 0;
      let images;
      let getPxPos;
      if (interlace) {
        images = interlaceUtils.getImagePasses(width, height);
        getPxPos = interlaceUtils.getInterlaceIterator(width, height);
      } else {
        let nonInterlacedPxPos = 0;
        getPxPos = function() {
          let returner = nonInterlacedPxPos;
          nonInterlacedPxPos += 4;
          return returner;
        };
        images = [{ width, height }];
      }
      for (let imageIndex = 0; imageIndex < images.length; imageIndex++) {
        if (depth === 8) {
          rawPos = mapImage8Bit(
            images[imageIndex],
            pxData,
            getPxPos,
            bpp,
            data,
            rawPos
          );
        } else {
          mapImageCustomBit(
            images[imageIndex],
            pxData,
            getPxPos,
            bpp,
            bits,
            maxBit
          );
        }
      }
      if (depth === 8) {
        if (rawPos !== data.length) {
          throw new Error("extra data found");
        }
      } else {
        bits.end();
      }
      return pxData;
    };
  }
});

// node_modules/pngjs/lib/format-normaliser.js
var require_format_normaliser = __commonJS({
  "node_modules/pngjs/lib/format-normaliser.js"(exports2, module2) {
    "use strict";
    function dePalette(indata, outdata, width, height, palette) {
      let pxPos = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let color = palette[indata[pxPos]];
          if (!color) {
            throw new Error("index " + indata[pxPos] + " not in palette");
          }
          for (let i = 0; i < 4; i++) {
            outdata[pxPos + i] = color[i];
          }
          pxPos += 4;
        }
      }
    }
    function replaceTransparentColor(indata, outdata, width, height, transColor) {
      let pxPos = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let makeTrans = false;
          if (transColor.length === 1) {
            if (transColor[0] === indata[pxPos]) {
              makeTrans = true;
            }
          } else if (transColor[0] === indata[pxPos] && transColor[1] === indata[pxPos + 1] && transColor[2] === indata[pxPos + 2]) {
            makeTrans = true;
          }
          if (makeTrans) {
            for (let i = 0; i < 4; i++) {
              outdata[pxPos + i] = 0;
            }
          }
          pxPos += 4;
        }
      }
    }
    function scaleDepth(indata, outdata, width, height, depth) {
      let maxOutSample = 255;
      let maxInSample = Math.pow(2, depth) - 1;
      let pxPos = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          for (let i = 0; i < 4; i++) {
            outdata[pxPos + i] = Math.floor(
              indata[pxPos + i] * maxOutSample / maxInSample + 0.5
            );
          }
          pxPos += 4;
        }
      }
    }
    module2.exports = function(indata, imageData, skipRescale = false) {
      let depth = imageData.depth;
      let width = imageData.width;
      let height = imageData.height;
      let colorType = imageData.colorType;
      let transColor = imageData.transColor;
      let palette = imageData.palette;
      let outdata = indata;
      if (colorType === 3) {
        dePalette(indata, outdata, width, height, palette);
      } else {
        if (transColor) {
          replaceTransparentColor(indata, outdata, width, height, transColor);
        }
        if (depth !== 8 && !skipRescale) {
          if (depth === 16) {
            outdata = Buffer.alloc(width * height * 4);
          }
          scaleDepth(indata, outdata, width, height, depth);
        }
      }
      return outdata;
    };
  }
});

// node_modules/pngjs/lib/parser-async.js
var require_parser_async = __commonJS({
  "node_modules/pngjs/lib/parser-async.js"(exports2, module2) {
    "use strict";
    var util = require("util");
    var zlib = require("zlib");
    var ChunkStream = require_chunkstream();
    var FilterAsync = require_filter_parse_async();
    var Parser = require_parser();
    var bitmapper = require_bitmapper();
    var formatNormaliser = require_format_normaliser();
    var ParserAsync = module2.exports = function(options) {
      ChunkStream.call(this);
      this._parser = new Parser(options, {
        read: this.read.bind(this),
        error: this._handleError.bind(this),
        metadata: this._handleMetaData.bind(this),
        gamma: this.emit.bind(this, "gamma"),
        palette: this._handlePalette.bind(this),
        transColor: this._handleTransColor.bind(this),
        finished: this._finished.bind(this),
        inflateData: this._inflateData.bind(this),
        simpleTransparency: this._simpleTransparency.bind(this),
        headersFinished: this._headersFinished.bind(this)
      });
      this._options = options;
      this.writable = true;
      this._parser.start();
    };
    util.inherits(ParserAsync, ChunkStream);
    ParserAsync.prototype._handleError = function(err) {
      this.emit("error", err);
      this.writable = false;
      this.destroy();
      if (this._inflate && this._inflate.destroy) {
        this._inflate.destroy();
      }
      if (this._filter) {
        this._filter.destroy();
        this._filter.on("error", function() {
        });
      }
      this.errord = true;
    };
    ParserAsync.prototype._inflateData = function(data) {
      if (!this._inflate) {
        if (this._bitmapInfo.interlace) {
          this._inflate = zlib.createInflate();
          this._inflate.on("error", this.emit.bind(this, "error"));
          this._filter.on("complete", this._complete.bind(this));
          this._inflate.pipe(this._filter);
        } else {
          let rowSize = (this._bitmapInfo.width * this._bitmapInfo.bpp * this._bitmapInfo.depth + 7 >> 3) + 1;
          let imageSize = rowSize * this._bitmapInfo.height;
          let chunkSize = Math.max(imageSize, zlib.Z_MIN_CHUNK);
          this._inflate = zlib.createInflate({ chunkSize });
          let leftToInflate = imageSize;
          let emitError = this.emit.bind(this, "error");
          this._inflate.on("error", function(err) {
            if (!leftToInflate) {
              return;
            }
            emitError(err);
          });
          this._filter.on("complete", this._complete.bind(this));
          let filterWrite = this._filter.write.bind(this._filter);
          this._inflate.on("data", function(chunk) {
            if (!leftToInflate) {
              return;
            }
            if (chunk.length > leftToInflate) {
              chunk = chunk.slice(0, leftToInflate);
            }
            leftToInflate -= chunk.length;
            filterWrite(chunk);
          });
          this._inflate.on("end", this._filter.end.bind(this._filter));
        }
      }
      this._inflate.write(data);
    };
    ParserAsync.prototype._handleMetaData = function(metaData) {
      this._metaData = metaData;
      this._bitmapInfo = Object.create(metaData);
      this._filter = new FilterAsync(this._bitmapInfo);
    };
    ParserAsync.prototype._handleTransColor = function(transColor) {
      this._bitmapInfo.transColor = transColor;
    };
    ParserAsync.prototype._handlePalette = function(palette) {
      this._bitmapInfo.palette = palette;
    };
    ParserAsync.prototype._simpleTransparency = function() {
      this._metaData.alpha = true;
    };
    ParserAsync.prototype._headersFinished = function() {
      this.emit("metadata", this._metaData);
    };
    ParserAsync.prototype._finished = function() {
      if (this.errord) {
        return;
      }
      if (!this._inflate) {
        this.emit("error", "No Inflate block");
      } else {
        this._inflate.end();
      }
    };
    ParserAsync.prototype._complete = function(filteredData) {
      if (this.errord) {
        return;
      }
      let normalisedBitmapData;
      try {
        let bitmapData = bitmapper.dataToBitMap(filteredData, this._bitmapInfo);
        normalisedBitmapData = formatNormaliser(
          bitmapData,
          this._bitmapInfo,
          this._options.skipRescale
        );
        bitmapData = null;
      } catch (ex) {
        this._handleError(ex);
        return;
      }
      this.emit("parsed", normalisedBitmapData);
    };
  }
});

// node_modules/pngjs/lib/bitpacker.js
var require_bitpacker = __commonJS({
  "node_modules/pngjs/lib/bitpacker.js"(exports2, module2) {
    "use strict";
    var constants = require_constants2();
    module2.exports = function(dataIn, width, height, options) {
      let outHasAlpha = [constants.COLORTYPE_COLOR_ALPHA, constants.COLORTYPE_ALPHA].indexOf(
        options.colorType
      ) !== -1;
      if (options.colorType === options.inputColorType) {
        let bigEndian = (function() {
          let buffer = new ArrayBuffer(2);
          new DataView(buffer).setInt16(
            0,
            256,
            true
            /* littleEndian */
          );
          return new Int16Array(buffer)[0] !== 256;
        })();
        if (options.bitDepth === 8 || options.bitDepth === 16 && bigEndian) {
          return dataIn;
        }
      }
      let data = options.bitDepth !== 16 ? dataIn : new Uint16Array(dataIn.buffer);
      let maxValue = 255;
      let inBpp = constants.COLORTYPE_TO_BPP_MAP[options.inputColorType];
      if (inBpp === 4 && !options.inputHasAlpha) {
        inBpp = 3;
      }
      let outBpp = constants.COLORTYPE_TO_BPP_MAP[options.colorType];
      if (options.bitDepth === 16) {
        maxValue = 65535;
        outBpp *= 2;
      }
      let outData = Buffer.alloc(width * height * outBpp);
      let inIndex = 0;
      let outIndex = 0;
      let bgColor = options.bgColor || {};
      if (bgColor.red === void 0) {
        bgColor.red = maxValue;
      }
      if (bgColor.green === void 0) {
        bgColor.green = maxValue;
      }
      if (bgColor.blue === void 0) {
        bgColor.blue = maxValue;
      }
      function getRGBA() {
        let red;
        let green;
        let blue;
        let alpha = maxValue;
        switch (options.inputColorType) {
          case constants.COLORTYPE_COLOR_ALPHA:
            alpha = data[inIndex + 3];
            red = data[inIndex];
            green = data[inIndex + 1];
            blue = data[inIndex + 2];
            break;
          case constants.COLORTYPE_COLOR:
            red = data[inIndex];
            green = data[inIndex + 1];
            blue = data[inIndex + 2];
            break;
          case constants.COLORTYPE_ALPHA:
            alpha = data[inIndex + 1];
            red = data[inIndex];
            green = red;
            blue = red;
            break;
          case constants.COLORTYPE_GRAYSCALE:
            red = data[inIndex];
            green = red;
            blue = red;
            break;
          default:
            throw new Error(
              "input color type:" + options.inputColorType + " is not supported at present"
            );
        }
        if (options.inputHasAlpha) {
          if (!outHasAlpha) {
            alpha /= maxValue;
            red = Math.min(
              Math.max(Math.round((1 - alpha) * bgColor.red + alpha * red), 0),
              maxValue
            );
            green = Math.min(
              Math.max(Math.round((1 - alpha) * bgColor.green + alpha * green), 0),
              maxValue
            );
            blue = Math.min(
              Math.max(Math.round((1 - alpha) * bgColor.blue + alpha * blue), 0),
              maxValue
            );
          }
        }
        return { red, green, blue, alpha };
      }
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let rgba = getRGBA(data, inIndex);
          switch (options.colorType) {
            case constants.COLORTYPE_COLOR_ALPHA:
            case constants.COLORTYPE_COLOR:
              if (options.bitDepth === 8) {
                outData[outIndex] = rgba.red;
                outData[outIndex + 1] = rgba.green;
                outData[outIndex + 2] = rgba.blue;
                if (outHasAlpha) {
                  outData[outIndex + 3] = rgba.alpha;
                }
              } else {
                outData.writeUInt16BE(rgba.red, outIndex);
                outData.writeUInt16BE(rgba.green, outIndex + 2);
                outData.writeUInt16BE(rgba.blue, outIndex + 4);
                if (outHasAlpha) {
                  outData.writeUInt16BE(rgba.alpha, outIndex + 6);
                }
              }
              break;
            case constants.COLORTYPE_ALPHA:
            case constants.COLORTYPE_GRAYSCALE: {
              let grayscale = (rgba.red + rgba.green + rgba.blue) / 3;
              if (options.bitDepth === 8) {
                outData[outIndex] = grayscale;
                if (outHasAlpha) {
                  outData[outIndex + 1] = rgba.alpha;
                }
              } else {
                outData.writeUInt16BE(grayscale, outIndex);
                if (outHasAlpha) {
                  outData.writeUInt16BE(rgba.alpha, outIndex + 2);
                }
              }
              break;
            }
            default:
              throw new Error("unrecognised color Type " + options.colorType);
          }
          inIndex += inBpp;
          outIndex += outBpp;
        }
      }
      return outData;
    };
  }
});

// node_modules/pngjs/lib/filter-pack.js
var require_filter_pack = __commonJS({
  "node_modules/pngjs/lib/filter-pack.js"(exports2, module2) {
    "use strict";
    var paethPredictor = require_paeth_predictor();
    function filterNone(pxData, pxPos, byteWidth, rawData, rawPos) {
      for (let x = 0; x < byteWidth; x++) {
        rawData[rawPos + x] = pxData[pxPos + x];
      }
    }
    function filterSumNone(pxData, pxPos, byteWidth) {
      let sum = 0;
      let length = pxPos + byteWidth;
      for (let i = pxPos; i < length; i++) {
        sum += Math.abs(pxData[i]);
      }
      return sum;
    }
    function filterSub(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let val = pxData[pxPos + x] - left;
        rawData[rawPos + x] = val;
      }
    }
    function filterSumSub(pxData, pxPos, byteWidth, bpp) {
      let sum = 0;
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let val = pxData[pxPos + x] - left;
        sum += Math.abs(val);
      }
      return sum;
    }
    function filterUp(pxData, pxPos, byteWidth, rawData, rawPos) {
      for (let x = 0; x < byteWidth; x++) {
        let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
        let val = pxData[pxPos + x] - up;
        rawData[rawPos + x] = val;
      }
    }
    function filterSumUp(pxData, pxPos, byteWidth) {
      let sum = 0;
      let length = pxPos + byteWidth;
      for (let x = pxPos; x < length; x++) {
        let up = pxPos > 0 ? pxData[x - byteWidth] : 0;
        let val = pxData[x] - up;
        sum += Math.abs(val);
      }
      return sum;
    }
    function filterAvg(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
        let val = pxData[pxPos + x] - (left + up >> 1);
        rawData[rawPos + x] = val;
      }
    }
    function filterSumAvg(pxData, pxPos, byteWidth, bpp) {
      let sum = 0;
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
        let val = pxData[pxPos + x] - (left + up >> 1);
        sum += Math.abs(val);
      }
      return sum;
    }
    function filterPaeth(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
        let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
        let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
        rawData[rawPos + x] = val;
      }
    }
    function filterSumPaeth(pxData, pxPos, byteWidth, bpp) {
      let sum = 0;
      for (let x = 0; x < byteWidth; x++) {
        let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
        let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
        let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
        let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
        sum += Math.abs(val);
      }
      return sum;
    }
    var filters = {
      0: filterNone,
      1: filterSub,
      2: filterUp,
      3: filterAvg,
      4: filterPaeth
    };
    var filterSums = {
      0: filterSumNone,
      1: filterSumSub,
      2: filterSumUp,
      3: filterSumAvg,
      4: filterSumPaeth
    };
    module2.exports = function(pxData, width, height, options, bpp) {
      let filterTypes;
      if (!("filterType" in options) || options.filterType === -1) {
        filterTypes = [0, 1, 2, 3, 4];
      } else if (typeof options.filterType === "number") {
        filterTypes = [options.filterType];
      } else {
        throw new Error("unrecognised filter types");
      }
      if (options.bitDepth === 16) {
        bpp *= 2;
      }
      let byteWidth = width * bpp;
      let rawPos = 0;
      let pxPos = 0;
      let rawData = Buffer.alloc((byteWidth + 1) * height);
      let sel = filterTypes[0];
      for (let y = 0; y < height; y++) {
        if (filterTypes.length > 1) {
          let min = Infinity;
          for (let i = 0; i < filterTypes.length; i++) {
            let sum = filterSums[filterTypes[i]](pxData, pxPos, byteWidth, bpp);
            if (sum < min) {
              sel = filterTypes[i];
              min = sum;
            }
          }
        }
        rawData[rawPos] = sel;
        rawPos++;
        filters[sel](pxData, pxPos, byteWidth, rawData, rawPos, bpp);
        rawPos += byteWidth;
        pxPos += byteWidth;
      }
      return rawData;
    };
  }
});

// node_modules/pngjs/lib/packer.js
var require_packer = __commonJS({
  "node_modules/pngjs/lib/packer.js"(exports2, module2) {
    "use strict";
    var constants = require_constants2();
    var CrcStream = require_crc();
    var bitPacker = require_bitpacker();
    var filter = require_filter_pack();
    var zlib = require("zlib");
    var Packer = module2.exports = function(options) {
      this._options = options;
      options.deflateChunkSize = options.deflateChunkSize || 32 * 1024;
      options.deflateLevel = options.deflateLevel != null ? options.deflateLevel : 9;
      options.deflateStrategy = options.deflateStrategy != null ? options.deflateStrategy : 3;
      options.inputHasAlpha = options.inputHasAlpha != null ? options.inputHasAlpha : true;
      options.deflateFactory = options.deflateFactory || zlib.createDeflate;
      options.bitDepth = options.bitDepth || 8;
      options.colorType = typeof options.colorType === "number" ? options.colorType : constants.COLORTYPE_COLOR_ALPHA;
      options.inputColorType = typeof options.inputColorType === "number" ? options.inputColorType : constants.COLORTYPE_COLOR_ALPHA;
      if ([
        constants.COLORTYPE_GRAYSCALE,
        constants.COLORTYPE_COLOR,
        constants.COLORTYPE_COLOR_ALPHA,
        constants.COLORTYPE_ALPHA
      ].indexOf(options.colorType) === -1) {
        throw new Error(
          "option color type:" + options.colorType + " is not supported at present"
        );
      }
      if ([
        constants.COLORTYPE_GRAYSCALE,
        constants.COLORTYPE_COLOR,
        constants.COLORTYPE_COLOR_ALPHA,
        constants.COLORTYPE_ALPHA
      ].indexOf(options.inputColorType) === -1) {
        throw new Error(
          "option input color type:" + options.inputColorType + " is not supported at present"
        );
      }
      if (options.bitDepth !== 8 && options.bitDepth !== 16) {
        throw new Error(
          "option bit depth:" + options.bitDepth + " is not supported at present"
        );
      }
    };
    Packer.prototype.getDeflateOptions = function() {
      return {
        chunkSize: this._options.deflateChunkSize,
        level: this._options.deflateLevel,
        strategy: this._options.deflateStrategy
      };
    };
    Packer.prototype.createDeflate = function() {
      return this._options.deflateFactory(this.getDeflateOptions());
    };
    Packer.prototype.filterData = function(data, width, height) {
      let packedData = bitPacker(data, width, height, this._options);
      let bpp = constants.COLORTYPE_TO_BPP_MAP[this._options.colorType];
      let filteredData = filter(packedData, width, height, this._options, bpp);
      return filteredData;
    };
    Packer.prototype._packChunk = function(type, data) {
      let len = data ? data.length : 0;
      let buf = Buffer.alloc(len + 12);
      buf.writeUInt32BE(len, 0);
      buf.writeUInt32BE(type, 4);
      if (data) {
        data.copy(buf, 8);
      }
      buf.writeInt32BE(
        CrcStream.crc32(buf.slice(4, buf.length - 4)),
        buf.length - 4
      );
      return buf;
    };
    Packer.prototype.packGAMA = function(gamma) {
      let buf = Buffer.alloc(4);
      buf.writeUInt32BE(Math.floor(gamma * constants.GAMMA_DIVISION), 0);
      return this._packChunk(constants.TYPE_gAMA, buf);
    };
    Packer.prototype.packIHDR = function(width, height) {
      let buf = Buffer.alloc(13);
      buf.writeUInt32BE(width, 0);
      buf.writeUInt32BE(height, 4);
      buf[8] = this._options.bitDepth;
      buf[9] = this._options.colorType;
      buf[10] = 0;
      buf[11] = 0;
      buf[12] = 0;
      return this._packChunk(constants.TYPE_IHDR, buf);
    };
    Packer.prototype.packIDAT = function(data) {
      return this._packChunk(constants.TYPE_IDAT, data);
    };
    Packer.prototype.packIEND = function() {
      return this._packChunk(constants.TYPE_IEND, null);
    };
  }
});

// node_modules/pngjs/lib/packer-async.js
var require_packer_async = __commonJS({
  "node_modules/pngjs/lib/packer-async.js"(exports2, module2) {
    "use strict";
    var util = require("util");
    var Stream = require("stream");
    var constants = require_constants2();
    var Packer = require_packer();
    var PackerAsync = module2.exports = function(opt) {
      Stream.call(this);
      let options = opt || {};
      this._packer = new Packer(options);
      this._deflate = this._packer.createDeflate();
      this.readable = true;
    };
    util.inherits(PackerAsync, Stream);
    PackerAsync.prototype.pack = function(data, width, height, gamma) {
      this.emit("data", Buffer.from(constants.PNG_SIGNATURE));
      this.emit("data", this._packer.packIHDR(width, height));
      if (gamma) {
        this.emit("data", this._packer.packGAMA(gamma));
      }
      let filteredData = this._packer.filterData(data, width, height);
      this._deflate.on("error", this.emit.bind(this, "error"));
      this._deflate.on(
        "data",
        function(compressedData) {
          this.emit("data", this._packer.packIDAT(compressedData));
        }.bind(this)
      );
      this._deflate.on(
        "end",
        function() {
          this.emit("data", this._packer.packIEND());
          this.emit("end");
        }.bind(this)
      );
      this._deflate.end(filteredData);
    };
  }
});

// node_modules/pngjs/lib/sync-inflate.js
var require_sync_inflate = __commonJS({
  "node_modules/pngjs/lib/sync-inflate.js"(exports2, module2) {
    "use strict";
    var assert = require("assert").ok;
    var zlib = require("zlib");
    var util = require("util");
    var kMaxLength = require("buffer").kMaxLength;
    function Inflate(opts) {
      if (!(this instanceof Inflate)) {
        return new Inflate(opts);
      }
      if (opts && opts.chunkSize < zlib.Z_MIN_CHUNK) {
        opts.chunkSize = zlib.Z_MIN_CHUNK;
      }
      zlib.Inflate.call(this, opts);
      this._offset = this._offset === void 0 ? this._outOffset : this._offset;
      this._buffer = this._buffer || this._outBuffer;
      if (opts && opts.maxLength != null) {
        this._maxLength = opts.maxLength;
      }
    }
    function createInflate(opts) {
      return new Inflate(opts);
    }
    function _close(engine, callback) {
      if (callback) {
        process.nextTick(callback);
      }
      if (!engine._handle) {
        return;
      }
      engine._handle.close();
      engine._handle = null;
    }
    Inflate.prototype._processChunk = function(chunk, flushFlag, asyncCb) {
      if (typeof asyncCb === "function") {
        return zlib.Inflate._processChunk.call(this, chunk, flushFlag, asyncCb);
      }
      let self = this;
      let availInBefore = chunk && chunk.length;
      let availOutBefore = this._chunkSize - this._offset;
      let leftToInflate = this._maxLength;
      let inOff = 0;
      let buffers = [];
      let nread = 0;
      let error;
      this.on("error", function(err) {
        error = err;
      });
      function handleChunk(availInAfter, availOutAfter) {
        if (self._hadError) {
          return;
        }
        let have = availOutBefore - availOutAfter;
        assert(have >= 0, "have should not go down");
        if (have > 0) {
          let out = self._buffer.slice(self._offset, self._offset + have);
          self._offset += have;
          if (out.length > leftToInflate) {
            out = out.slice(0, leftToInflate);
          }
          buffers.push(out);
          nread += out.length;
          leftToInflate -= out.length;
          if (leftToInflate === 0) {
            return false;
          }
        }
        if (availOutAfter === 0 || self._offset >= self._chunkSize) {
          availOutBefore = self._chunkSize;
          self._offset = 0;
          self._buffer = Buffer.allocUnsafe(self._chunkSize);
        }
        if (availOutAfter === 0) {
          inOff += availInBefore - availInAfter;
          availInBefore = availInAfter;
          return true;
        }
        return false;
      }
      assert(this._handle, "zlib binding closed");
      let res;
      do {
        res = this._handle.writeSync(
          flushFlag,
          chunk,
          // in
          inOff,
          // in_off
          availInBefore,
          // in_len
          this._buffer,
          // out
          this._offset,
          //out_off
          availOutBefore
        );
        res = res || this._writeState;
      } while (!this._hadError && handleChunk(res[0], res[1]));
      if (this._hadError) {
        throw error;
      }
      if (nread >= kMaxLength) {
        _close(this);
        throw new RangeError(
          "Cannot create final Buffer. It would be larger than 0x" + kMaxLength.toString(16) + " bytes"
        );
      }
      let buf = Buffer.concat(buffers, nread);
      _close(this);
      return buf;
    };
    util.inherits(Inflate, zlib.Inflate);
    function zlibBufferSync(engine, buffer) {
      if (typeof buffer === "string") {
        buffer = Buffer.from(buffer);
      }
      if (!(buffer instanceof Buffer)) {
        throw new TypeError("Not a string or buffer");
      }
      let flushFlag = engine._finishFlushFlag;
      if (flushFlag == null) {
        flushFlag = zlib.Z_FINISH;
      }
      return engine._processChunk(buffer, flushFlag);
    }
    function inflateSync(buffer, opts) {
      return zlibBufferSync(new Inflate(opts), buffer);
    }
    module2.exports = exports2 = inflateSync;
    exports2.Inflate = Inflate;
    exports2.createInflate = createInflate;
    exports2.inflateSync = inflateSync;
  }
});

// node_modules/pngjs/lib/sync-reader.js
var require_sync_reader = __commonJS({
  "node_modules/pngjs/lib/sync-reader.js"(exports2, module2) {
    "use strict";
    var SyncReader = module2.exports = function(buffer) {
      this._buffer = buffer;
      this._reads = [];
    };
    SyncReader.prototype.read = function(length, callback) {
      this._reads.push({
        length: Math.abs(length),
        // if length < 0 then at most this length
        allowLess: length < 0,
        func: callback
      });
    };
    SyncReader.prototype.process = function() {
      while (this._reads.length > 0 && this._buffer.length) {
        let read = this._reads[0];
        if (this._buffer.length && (this._buffer.length >= read.length || read.allowLess)) {
          this._reads.shift();
          let buf = this._buffer;
          this._buffer = buf.slice(read.length);
          read.func.call(this, buf.slice(0, read.length));
        } else {
          break;
        }
      }
      if (this._reads.length > 0) {
        throw new Error("There are some read requests waitng on finished stream");
      }
      if (this._buffer.length > 0) {
        throw new Error("unrecognised content at end of stream");
      }
    };
  }
});

// node_modules/pngjs/lib/filter-parse-sync.js
var require_filter_parse_sync = __commonJS({
  "node_modules/pngjs/lib/filter-parse-sync.js"(exports2) {
    "use strict";
    var SyncReader = require_sync_reader();
    var Filter = require_filter_parse();
    exports2.process = function(inBuffer, bitmapInfo) {
      let outBuffers = [];
      let reader = new SyncReader(inBuffer);
      let filter = new Filter(bitmapInfo, {
        read: reader.read.bind(reader),
        write: function(bufferPart) {
          outBuffers.push(bufferPart);
        },
        complete: function() {
        }
      });
      filter.start();
      reader.process();
      return Buffer.concat(outBuffers);
    };
  }
});

// node_modules/pngjs/lib/parser-sync.js
var require_parser_sync = __commonJS({
  "node_modules/pngjs/lib/parser-sync.js"(exports2, module2) {
    "use strict";
    var hasSyncZlib = true;
    var zlib = require("zlib");
    var inflateSync = require_sync_inflate();
    if (!zlib.deflateSync) {
      hasSyncZlib = false;
    }
    var SyncReader = require_sync_reader();
    var FilterSync = require_filter_parse_sync();
    var Parser = require_parser();
    var bitmapper = require_bitmapper();
    var formatNormaliser = require_format_normaliser();
    module2.exports = function(buffer, options) {
      if (!hasSyncZlib) {
        throw new Error(
          "To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0"
        );
      }
      let err;
      function handleError(_err_) {
        err = _err_;
      }
      let metaData;
      function handleMetaData(_metaData_) {
        metaData = _metaData_;
      }
      function handleTransColor(transColor) {
        metaData.transColor = transColor;
      }
      function handlePalette(palette) {
        metaData.palette = palette;
      }
      function handleSimpleTransparency() {
        metaData.alpha = true;
      }
      let gamma;
      function handleGamma(_gamma_) {
        gamma = _gamma_;
      }
      let inflateDataList = [];
      function handleInflateData(inflatedData2) {
        inflateDataList.push(inflatedData2);
      }
      let reader = new SyncReader(buffer);
      let parser = new Parser(options, {
        read: reader.read.bind(reader),
        error: handleError,
        metadata: handleMetaData,
        gamma: handleGamma,
        palette: handlePalette,
        transColor: handleTransColor,
        inflateData: handleInflateData,
        simpleTransparency: handleSimpleTransparency
      });
      parser.start();
      reader.process();
      if (err) {
        throw err;
      }
      let inflateData = Buffer.concat(inflateDataList);
      inflateDataList.length = 0;
      let inflatedData;
      if (metaData.interlace) {
        inflatedData = zlib.inflateSync(inflateData);
      } else {
        let rowSize = (metaData.width * metaData.bpp * metaData.depth + 7 >> 3) + 1;
        let imageSize = rowSize * metaData.height;
        inflatedData = inflateSync(inflateData, {
          chunkSize: imageSize,
          maxLength: imageSize
        });
      }
      inflateData = null;
      if (!inflatedData || !inflatedData.length) {
        throw new Error("bad png - invalid inflate data response");
      }
      let unfilteredData = FilterSync.process(inflatedData, metaData);
      inflateData = null;
      let bitmapData = bitmapper.dataToBitMap(unfilteredData, metaData);
      unfilteredData = null;
      let normalisedBitmapData = formatNormaliser(
        bitmapData,
        metaData,
        options.skipRescale
      );
      metaData.data = normalisedBitmapData;
      metaData.gamma = gamma || 0;
      return metaData;
    };
  }
});

// node_modules/pngjs/lib/packer-sync.js
var require_packer_sync = __commonJS({
  "node_modules/pngjs/lib/packer-sync.js"(exports2, module2) {
    "use strict";
    var hasSyncZlib = true;
    var zlib = require("zlib");
    if (!zlib.deflateSync) {
      hasSyncZlib = false;
    }
    var constants = require_constants2();
    var Packer = require_packer();
    module2.exports = function(metaData, opt) {
      if (!hasSyncZlib) {
        throw new Error(
          "To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0"
        );
      }
      let options = opt || {};
      let packer = new Packer(options);
      let chunks = [];
      chunks.push(Buffer.from(constants.PNG_SIGNATURE));
      chunks.push(packer.packIHDR(metaData.width, metaData.height));
      if (metaData.gamma) {
        chunks.push(packer.packGAMA(metaData.gamma));
      }
      let filteredData = packer.filterData(
        metaData.data,
        metaData.width,
        metaData.height
      );
      let compressedData = zlib.deflateSync(
        filteredData,
        packer.getDeflateOptions()
      );
      filteredData = null;
      if (!compressedData || !compressedData.length) {
        throw new Error("bad png - invalid compressed data response");
      }
      chunks.push(packer.packIDAT(compressedData));
      chunks.push(packer.packIEND());
      return Buffer.concat(chunks);
    };
  }
});

// node_modules/pngjs/lib/png-sync.js
var require_png_sync = __commonJS({
  "node_modules/pngjs/lib/png-sync.js"(exports2) {
    "use strict";
    var parse = require_parser_sync();
    var pack = require_packer_sync();
    exports2.read = function(buffer, options) {
      return parse(buffer, options || {});
    };
    exports2.write = function(png, options) {
      return pack(png, options);
    };
  }
});

// node_modules/pngjs/lib/png.js
var require_png = __commonJS({
  "node_modules/pngjs/lib/png.js"(exports2) {
    "use strict";
    var util = require("util");
    var Stream = require("stream");
    var Parser = require_parser_async();
    var Packer = require_packer_async();
    var PNGSync = require_png_sync();
    var PNG = exports2.PNG = function(options) {
      Stream.call(this);
      options = options || {};
      this.width = options.width | 0;
      this.height = options.height | 0;
      this.data = this.width > 0 && this.height > 0 ? Buffer.alloc(4 * this.width * this.height) : null;
      if (options.fill && this.data) {
        this.data.fill(0);
      }
      this.gamma = 0;
      this.readable = this.writable = true;
      this._parser = new Parser(options);
      this._parser.on("error", this.emit.bind(this, "error"));
      this._parser.on("close", this._handleClose.bind(this));
      this._parser.on("metadata", this._metadata.bind(this));
      this._parser.on("gamma", this._gamma.bind(this));
      this._parser.on(
        "parsed",
        function(data) {
          this.data = data;
          this.emit("parsed", data);
        }.bind(this)
      );
      this._packer = new Packer(options);
      this._packer.on("data", this.emit.bind(this, "data"));
      this._packer.on("end", this.emit.bind(this, "end"));
      this._parser.on("close", this._handleClose.bind(this));
      this._packer.on("error", this.emit.bind(this, "error"));
    };
    util.inherits(PNG, Stream);
    PNG.sync = PNGSync;
    PNG.prototype.pack = function() {
      if (!this.data || !this.data.length) {
        this.emit("error", "No data provided");
        return this;
      }
      process.nextTick(
        function() {
          this._packer.pack(this.data, this.width, this.height, this.gamma);
        }.bind(this)
      );
      return this;
    };
    PNG.prototype.parse = function(data, callback) {
      if (callback) {
        let onParsed, onError;
        onParsed = function(parsedData) {
          this.removeListener("error", onError);
          this.data = parsedData;
          callback(null, this);
        }.bind(this);
        onError = function(err) {
          this.removeListener("parsed", onParsed);
          callback(err, null);
        }.bind(this);
        this.once("parsed", onParsed);
        this.once("error", onError);
      }
      this.end(data);
      return this;
    };
    PNG.prototype.write = function(data) {
      this._parser.write(data);
      return true;
    };
    PNG.prototype.end = function(data) {
      this._parser.end(data);
    };
    PNG.prototype._metadata = function(metadata) {
      this.width = metadata.width;
      this.height = metadata.height;
      this.emit("metadata", metadata);
    };
    PNG.prototype._gamma = function(gamma) {
      this.gamma = gamma;
    };
    PNG.prototype._handleClose = function() {
      if (!this._parser.writable && !this._packer.readable) {
        this.emit("close");
      }
    };
    PNG.bitblt = function(src, dst, srcX, srcY, width, height, deltaX, deltaY) {
      srcX |= 0;
      srcY |= 0;
      width |= 0;
      height |= 0;
      deltaX |= 0;
      deltaY |= 0;
      if (srcX > src.width || srcY > src.height || srcX + width > src.width || srcY + height > src.height) {
        throw new Error("bitblt reading outside image");
      }
      if (deltaX > dst.width || deltaY > dst.height || deltaX + width > dst.width || deltaY + height > dst.height) {
        throw new Error("bitblt writing outside image");
      }
      for (let y = 0; y < height; y++) {
        src.data.copy(
          dst.data,
          (deltaY + y) * dst.width + deltaX << 2,
          (srcY + y) * src.width + srcX << 2,
          (srcY + y) * src.width + srcX + width << 2
        );
      }
    };
    PNG.prototype.bitblt = function(dst, srcX, srcY, width, height, deltaX, deltaY) {
      PNG.bitblt(this, dst, srcX, srcY, width, height, deltaX, deltaY);
      return this;
    };
    PNG.adjustGamma = function(src) {
      if (src.gamma) {
        for (let y = 0; y < src.height; y++) {
          for (let x = 0; x < src.width; x++) {
            let idx = src.width * y + x << 2;
            for (let i = 0; i < 3; i++) {
              let sample = src.data[idx + i] / 255;
              sample = Math.pow(sample, 1 / 2.2 / src.gamma);
              src.data[idx + i] = Math.round(sample * 255);
            }
          }
        }
        src.gamma = 0;
      }
    };
    PNG.prototype.adjustGamma = function() {
      PNG.adjustGamma(this);
    };
  }
});

// lib/matcher.js
var require_matcher = __commonJS({
  "lib/matcher.js"(exports2, module2) {
    var { PNG } = require_png();
    function decode(buf) {
      return PNG.sync.read(buf);
    }
    function toGray(png) {
      const { width, height, data } = png;
      const g = new Float32Array(width * height);
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const a = data[i + 3] / 255;
        const v = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        g[p] = v * a + 255 * (1 - a);
      }
      return { w: width, h: height, g };
    }
    function downscale(img, f) {
      const w = Math.floor(img.w / f);
      const h = Math.floor(img.h / f);
      const g = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let s = 0;
          for (let dy = 0; dy < f; dy++) {
            for (let dx = 0; dx < f; dx++) s += img.g[(y * f + dy) * img.w + (x * f + dx)];
          }
          g[y * w + x] = s / (f * f);
        }
      }
      return { w, h, g };
    }
    function nccSearch(S, T, x0, y0, x1, y1) {
      const tw = T.w;
      const th = T.h;
      const n = tw * th;
      let tSum = 0;
      for (let i = 0; i < n; i++) tSum += T.g[i];
      const tMean = tSum / n;
      const tz = new Float32Array(n);
      let tVar = 0;
      for (let i = 0; i < n; i++) {
        tz[i] = T.g[i] - tMean;
        tVar += tz[i] * tz[i];
      }
      const W = S.w + 1;
      const sum = new Float64Array(W * (S.h + 1));
      const sum2 = new Float64Array(W * (S.h + 1));
      for (let y = 0; y < S.h; y++) {
        let rs = 0;
        let rs2 = 0;
        for (let x = 0; x < S.w; x++) {
          const v = S.g[y * S.w + x];
          rs += v;
          rs2 += v * v;
          sum[(y + 1) * W + (x + 1)] = sum[y * W + (x + 1)] + rs;
          sum2[(y + 1) * W + (x + 1)] = sum2[y * W + (x + 1)] + rs2;
        }
      }
      const rect = (ii, ax, ay, bx, by) => ii[by * W + bx] - ii[ay * W + bx] - ii[by * W + ax] + ii[ay * W + ax];
      let best = { x: -1, y: -1, score: -2 };
      const maxY = Math.min(S.h - th, y1);
      const maxX = Math.min(S.w - tw, x1);
      for (let y = Math.max(0, y0); y <= maxY; y++) {
        for (let x = Math.max(0, x0); x <= maxX; x++) {
          const sSum = rect(sum, x, y, x + tw, y + th);
          const sSum2 = rect(sum2, x, y, x + tw, y + th);
          let ts = 0;
          for (let ty = 0; ty < th; ty++) {
            const so = (y + ty) * S.w + x;
            const to = ty * tw;
            for (let tx = 0; tx < tw; tx++) ts += S.g[so + tx] * tz[to + tx];
          }
          const sVar = sSum2 - sSum * sSum / n;
          const denom = Math.sqrt(Math.max(tVar, 1e-6) * Math.max(sVar, 1e-6));
          const score = denom > 0 ? ts / denom : 0;
          if (score > best.score) best = { x, y, score };
        }
      }
      return best;
    }
    function findTemplate(screenBuf, templateBuf, opts = {}) {
      const scales = Array.isArray(opts.scales) && opts.scales.length ? opts.scales : [1];
      if (scales.length === 1 && scales[0] === 1) return findTemplateSingle(screenBuf, templateBuf, opts);
      let best = null;
      for (const s of scales) {
        const scale = Number(s);
        if (!scale || scale <= 0) continue;
        let tplBuf = templateBuf;
        try {
          if (scale !== 1) tplBuf = resizePng(templateBuf, scale);
        } catch (e) {
          continue;
        }
        let found = null;
        try {
          found = findTemplateSingle(screenBuf, tplBuf, { ...opts, scales: void 0 });
        } catch (e) {
          continue;
        }
        if (!best || found.score > best.score) best = { ...found, scale };
      }
      if (!best) throw new Error("\u591A\u5C3A\u5EA6\u5339\u914D\u5931\u8D25\uFF1A\u6A21\u677F\u5C3A\u5BF8\u6216\u7F29\u653E\u6BD4\u4F8B\u4E0D\u53EF\u7528");
      return best;
    }
    function findTemplateSingle(screenBuf, templateBuf, opts = {}) {
      const dpr = opts.dpr || 1;
      const S = toGray(decode(screenBuf));
      const T = toGray(decode(templateBuf));
      if (T.w > S.w || T.h > S.h) throw new Error("\u6A21\u677F\u5C3A\u5BF8\u5927\u4E8E\u5C4F\u5E55\u622A\u56FE\uFF0C\u65E0\u6CD5\u5339\u914D");
      const maxFactor = Math.max(1, Math.floor(Math.min(S.w / T.w, S.h / T.h)));
      const f = Math.max(1, Math.min(opts.coarse || 4, maxFactor));
      let coarse;
      if (f > 1) {
        const Sf = downscale(S, f);
        const Tf = downscale(T, f);
        coarse = nccSearch(Sf, Tf, 0, 0, Sf.w - Tf.w, Sf.h - Tf.h);
      } else {
        coarse = { x: 0, y: 0, score: -2 };
      }
      const cx = coarse.x * f;
      const cy = coarse.y * f;
      const win = Math.max(2, f * 2);
      const fine = nccSearch(
        S,
        T,
        cx - win,
        cy - win,
        Math.min(cx + win, S.w - T.w),
        Math.min(cy + win, S.h - T.h)
      );
      return {
        x: fine.x / dpr,
        y: fine.y / dpr,
        score: fine.score,
        w: T.w / dpr,
        h: T.h / dpr
      };
    }
    function aHash(pngBuf) {
      const img = toGray(decode(pngBuf));
      const N = 16;
      const cell = new Float32Array(N * N);
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const x0 = Math.floor(x * img.w / N);
          const x1 = Math.max(x0 + 1, Math.floor((x + 1) * img.w / N));
          const y0 = Math.floor(y * img.h / N);
          const y1 = Math.max(y0 + 1, Math.floor((y + 1) * img.h / N));
          let sum = 0;
          let cnt = 0;
          for (let yy = y0; yy < y1; yy++) {
            for (let xx = x0; xx < x1; xx++) {
              sum += img.g[yy * img.w + xx];
              cnt++;
            }
          }
          cell[y * N + x] = cnt ? sum / cnt : 0;
        }
      }
      let mean = 0;
      for (let i = 0; i < cell.length; i++) mean += cell[i];
      mean /= cell.length;
      let variance = 0;
      for (let i = 0; i < cell.length; i++) variance += (cell[i] - mean) * (cell[i] - mean);
      variance /= cell.length;
      let hash = "";
      for (let i = 0; i < cell.length; i += 4) {
        let nib = 0;
        for (let b = 0; b < 4; b++) nib = nib << 1 | (cell[i + b] > mean ? 1 : 0);
        hash += nib.toString(16);
      }
      return { hash, mean, std: Math.sqrt(variance) };
    }
    function resizePng(buf, scale) {
      if (!scale || scale === 1) return buf;
      const src = decode(buf);
      const w = Math.max(1, Math.round(src.width * scale));
      const h = Math.max(1, Math.round(src.height * scale));
      const dst = new PNG({ width: w, height: h });
      const sx = src.width / w;
      const sy = src.height / h;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;
          let cnt = 0;
          const x0 = Math.floor(x * sx);
          const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
          const y0 = Math.floor(y * sy);
          const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
          for (let yy = y0; yy < y1; yy++) {
            for (let xx = x0; xx < x1; xx++) {
              const i = (yy * src.width + xx) * 4;
              r += src.data[i];
              g += src.data[i + 1];
              b += src.data[i + 2];
              a += src.data[i + 3];
              cnt++;
            }
          }
          const o = (y * w + x) * 4;
          dst.data[o] = Math.round(r / cnt);
          dst.data[o + 1] = Math.round(g / cnt);
          dst.data[o + 2] = Math.round(b / cnt);
          dst.data[o + 3] = Math.round(a / cnt);
        }
      }
      return PNG.sync.write(dst);
    }
    function stitchPngs(buffers, { direction = "vertical", overlap = 0 } = {}) {
      if (!Array.isArray(buffers) || !buffers.length) throw new Error("\u6CA1\u6709\u53EF\u62FC\u63A5\u7684\u56FE\u7247");
      const pngs = buffers.map(decode);
      const ov = Math.max(0, Math.min(Number(overlap) || 0, Math.min(...pngs.map((p) => direction === "vertical" ? p.height : p.width)) - 1));
      if (direction === "horizontal") {
        const h2 = Math.max(...pngs.map((p) => p.height));
        const w2 = pngs.reduce((n, p) => n + p.width, 0) - ov * (pngs.length - 1);
        const out2 = new PNG({ width: w2, height: h2 });
        let x = 0;
        for (let k = 0; k < pngs.length; k++) {
          const p = pngs[k];
          const off = k === 0 ? 0 : ov;
          for (let y2 = 0; y2 < p.height; y2++) {
            p.data.copy(out2.data, (y2 * w2 + x) * 4, (y2 * p.width + off) * 4, (y2 * p.width + p.width) * 4);
          }
          x += p.width - off;
        }
        return PNG.sync.write(out2);
      }
      const w = Math.max(...pngs.map((p) => p.width));
      const h = pngs.reduce((n, p) => n + p.height, 0) - ov * (pngs.length - 1);
      const out = new PNG({ width: w, height: h });
      let y = 0;
      for (let k = 0; k < pngs.length; k++) {
        const p = pngs[k];
        const off = k === 0 ? 0 : ov;
        for (let r = off; r < p.height; r++) {
          p.data.copy(out.data, y * w * 4, r * p.width * 4, (r * p.width + p.width) * 4);
          y++;
        }
      }
      return PNG.sync.write(out);
    }
    module2.exports = { decode, toGray, downscale, nccSearch, findTemplate, aHash, resizePng, stitchPngs };
  }
});

// lib/driver.js
var require_driver = __commonJS({
  "lib/driver.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { CdpClient, sleep } = require_cdp();
    var { findTemplate, aHash, resizePng } = require_matcher();
    var FALLBACK_OFFSET = { x: 0, y: 0 };
    var FALLBACK_DPR = 2;
    function fitAffine(s1, s2) {
      const dcx = s2.client.x - s1.client.x;
      const dcy = s2.client.y - s1.client.y;
      if (Math.abs(dcx) < 4 || Math.abs(dcy) < 4) return null;
      const mx = (s2.page.x - s1.page.x) / dcx;
      const my = (s2.page.y - s1.page.y) / dcy;
      if (!isFinite(mx) || !isFinite(my)) return null;
      return { mx, my, tx: s1.page.x - mx * s1.client.x, ty: s1.page.y - my * s1.client.y };
    }
    var ARTIFACTS_SUBDIR = ".wx-autotest";
    function ensureGitIgnore(projectRoot) {
      try {
        const gi = path.join(projectRoot, ".gitignore");
        const entry = ARTIFACTS_SUBDIR + "/";
        const esc = ARTIFACTS_SUBDIR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (fs.existsSync(gi)) {
          const txt = fs.readFileSync(gi, "utf8");
          if (!new RegExp("(^|\\n)\\s*" + esc + "/?\\s*(\\n|$)").test(txt)) {
            fs.appendFileSync(gi, (txt.endsWith("\n") ? "" : "\n") + "\n# AI \u81EA\u52A8\u5316\u6D4B\u8BD5\u4EA7\u7269\n" + entry + "\n");
          }
        } else if (fs.existsSync(path.join(projectRoot, ".git"))) {
          fs.writeFileSync(gi, "# AI \u81EA\u52A8\u5316\u6D4B\u8BD5\u4EA7\u7269\n" + entry + "\n");
        }
      } catch (e) {
      }
    }
    var INSTALL_PROBE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const P = G.__autoTestProbe || (G.__autoTestProbe = { count: 0, touches: [], bootedAt: Date.now(), installed: false })
  if (!P.installed && typeof wx !== 'undefined' && wx.onTouchStart) {
    P.installed = true
    try {
      wx.onTouchStart((e) => {
        const t = e.touches && e.touches[0]
        if (!t) return
        P.count += 1
        P.touches.push({ x: t.clientX, y: t.clientY, t: Date.now() })
        if (P.touches.length > 20) P.touches.shift()
      })
    } catch (err) {
      return JSON.stringify({ ok: false, reason: String(err && err.message) })
    }
  }
  return JSON.stringify({ ok: true, installed: !!P.installed, count: P.count })
})()`;
    var STATE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const out = { hasGameGlobal: !!G, hasDatabus: false }
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  out.render = R ? { installed: !!R.installed, frames: R.frames | 0, fps: Math.round((R.fps || 0) * 10) / 10 } : null
  if (!G) return JSON.stringify(out)
  const d = G.databus || null
  if (d) {
    out.hasDatabus = true
    out.isGameOver = !!d.isGameOver
    out.score = (typeof d.score === 'number') ? d.score : null
    out.frame = (typeof d.frame === 'number') ? d.frame : null
    if (Array.isArray(d.bullets)) out.bullets = d.bullets.length
    if (Array.isArray(d.enemys)) out.enemys = d.enemys.length
  }
  const m = G.__main
  const p = (m && m.player) || null
  out.player = p ? { x: p.x, y: p.y, w: p.width, h: p.height, touched: !!p.touched } : null
  const probe = G.__autoTestProbe || G.__probe || null
  out.probe = probe ? {
    installed: !!probe.installed,
    count: probe.count | 0,
    lastTouch: probe.touches && probe.touches.length ? probe.touches[probe.touches.length - 1] : null
  } : null
  return JSON.stringify(out)
})()`;
    var INSTALL_RENDER_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const root = G || (typeof globalThis !== 'undefined' ? globalThis : null)
  if (!root) return JSON.stringify({ ok: false, reason: 'no global' })
  const R = root.__autoTestRender || (root.__autoTestRender = {
    installed: false, frames: 0, fps: 0, startedAt: Date.now(), lastAt: 0
  })
  if (R.installed) return JSON.stringify({ ok: true, installed: true, frames: R.frames, fps: R.fps })
  R.installed = true
  const schedule = (fn) => {
    try {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
      else setTimeout(() => fn(Date.now()), 16)
    } catch (e) {
      setTimeout(() => fn(Date.now()), 16)
    }
  }
  const tick = (ts) => {
    try {
      R.frames += 1
      const now = (typeof ts === 'number') ? ts : Date.now()
      if (R.lastAt) {
        const dt = now - R.lastAt
        if (dt > 0 && dt < 2000) {
          const inst = 1000 / dt
          R.fps = R.fps ? R.fps * 0.9 + inst * 0.1 : inst
        }
      }
      R.lastAt = now
    } catch (e) {}
    schedule(tick)
  }
  schedule(tick)
  return JSON.stringify({ ok: true, installed: true, frames: 0, fps: 0 })
})()`;
    var RENDER_STATS_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  if (!R) return JSON.stringify({ installed: false, frames: null, fps: null })
  return JSON.stringify({
    installed: !!R.installed,
    frames: R.frames | 0,
    fps: Math.round((R.fps || 0) * 10) / 10,
    startedAt: R.startedAt || null
  })
})()`;
    var LAYOUT_EXPR = `(() => {
  const out = { ok: false }
  let sys = null
  try { if (typeof wx !== 'undefined' && wx.getSystemInfoSync) sys = wx.getSystemInfoSync() } catch (e) {}
  const c = (typeof GameGlobal !== 'undefined' && GameGlobal.canvas) || (typeof canvas !== 'undefined' ? canvas : null)
  let rect = null
  try { if (c && c.getBoundingClientRect) rect = c.getBoundingClientRect() } catch (e) {}
  const rectW = rect && Number(rect.width) > 0 ? Number(rect.width) : null
  const rectH = rect && Number(rect.height) > 0 ? Number(rect.height) : null
  const dpr = (sys && sys.pixelRatio) || (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 0) || 0
  // \u5C3A\u5BF8\u4F18\u5148\u7EA7\uFF1AgetSystemInfoSync\uFF08\u7A97\u53E3\u903B\u8F91\u5C3A\u5BF8\uFF0C\u6700\u53EF\u9760\uFF09> rect\uFF08CSS \u5C3A\u5BF8\uFF09> canvas.width/dpr\uFF08\u53EF\u80FD\u7269\u7406\u50CF\u7D20\uFF09
  const gameW = (sys && sys.windowWidth) || rectW || (c && Number(c.width) > 0 && dpr > 0 ? c.width / dpr : null)
  const gameH = (sys && sys.windowHeight) || rectH || (c && Number(c.height) > 0 && dpr > 0 ? c.height / dpr : null)
  let x = null, y = null
  if (rect) {
    x = rect.x != null ? Number(rect.x) : (rect.left != null ? Number(rect.left) : null)
    y = rect.y != null ? Number(rect.y) : (rect.top != null ? Number(rect.top) : null)
  }
  if (gameW && gameH) {
    out.ok = true
    out.gameW = gameW
    out.gameH = gameH
    out.dpr = dpr
    out.source = sys ? 'systemInfo' : 'canvas'
    out.rect = rect ? { x, y, width: Number(rect.width) || 0, height: Number(rect.height) || 0, origin: x != null && isFinite(x) && isFinite(y) } : null
  }
  return JSON.stringify(out)
})()`;
    var GameDriver = class {
      constructor(opts = {}) {
        this.port = opts.port || Number(process.env.MINIGAME_CDP_PORT) || 9222;
        this.explicitArtifactsDir = opts.artifactsDir ? path.resolve(opts.artifactsDir) : null;
        this.artifactsDir = this.explicitArtifactsDir || process.env.MINIGAME_ARTIFACTS_DIR || path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : path.join(__dirname, ".."), "artifacts");
        this.projectRoot = null;
        this.client = null;
        this._layout = null;
        this._offset = null;
        this._transform = null;
        this.pendingReloadAt = null;
      }
      // 游戏坐标 → 页面坐标（仿射）。校准完成前等同恒等映射
      gameToPage(gx, gy) {
        const t = this._transform;
        if (!t) return { x: gx, y: gy };
        return { x: t.mx * gx + t.tx, y: t.my * gy + t.ty };
      }
      // attach 后调用：优先级 explicitArtifactsDir > MINIGAME_ARTIFACTS_DIR > <被测工程>/.wx-autotest/ > 构造时默认
      // 工程根目录来源：attach 参数 > 开发者工具工程窗口解析 > MINIGAME_PROJECT_ROOT 环境变量
      applyArtifactsPolicy(projectRoot) {
        this.projectRoot = projectRoot || this.projectRoot || null;
        if (this.explicitArtifactsDir || process.env.MINIGAME_ARTIFACTS_DIR) return;
        const root = this.projectRoot || this.client && this.client.projectPath || process.env.MINIGAME_PROJECT_ROOT || null;
        if (!root || !fs.existsSync(root)) return;
        this.projectRoot = root;
        const dir = path.join(root, ARTIFACTS_SUBDIR);
        if (this.artifactsDir === dir) return;
        this.artifactsDir = dir;
        try {
          fs.mkdirSync(dir, { recursive: true });
        } catch (e) {
        }
        ensureGitIgnore(root);
      }
      get cdp() {
        if (!this.client) throw new Error("\u9A71\u52A8\u5C42\u672A\u8FDE\u63A5\uFF0C\u8BF7\u5148\u8C03\u7528 attach");
        return this.client;
      }
      get connected() {
        return !!(this.client && !this.client.closed);
      }
      // 转发 CDP 事件：exception / consoleError
      on(event, fn) {
        this.cdp.on(event, fn);
        return this;
      }
      async attach({
        calibrate = true,
        installProbe = true,
        installRender = true,
        contextExpr = null,
        calibratePoint = null,
        projectRoot = null
      } = {}) {
        await this.close();
        this.client = await CdpClient.attach({ port: this.port, contextExpr, projectRoot: this.projectRoot || projectRoot || null });
        await this.client.init({ contextExpr });
        this.applyArtifactsPolicy(projectRoot);
        if (installProbe) await this.installProbe().catch(() => null);
        if (installRender) await this.installRender().catch(() => null);
        if (calibrate) {
          await this.calibrate(calibratePoint ? { point: calibratePoint } : {}).catch(() => null);
        }
        return this;
      }
      async close() {
        if (this.client) {
          this.client.close();
          this.client = null;
        }
        this._layout = null;
        this._offset = null;
        this._transform = null;
        this._calibration = null;
      }
      async eval(expression) {
        return this.cdp.evaluate(expression);
      }
      // ---------- 运行时探针 ----------
      async installProbe() {
        const raw = await this.eval(INSTALL_PROBE_EXPR);
        return raw ? JSON.parse(raw) : { ok: false };
      }
      // 渲染探针：安装后可用 renderStats() 读真实 FPS，不依赖游戏自身帧号
      async installRender() {
        const raw = await this.eval(INSTALL_RENDER_EXPR);
        return parseMaybeJSON(raw) || { ok: false };
      }
      async renderStats() {
        let raw = null;
        try {
          raw = await this.eval(RENDER_STATS_EXPR);
        } catch (e) {
          return { installed: false, frames: null, fps: null, error: e.message };
        }
        return parseMaybeJSON(raw) || { installed: false, frames: null, fps: null };
      }
      // ---------- 触控映射校准（仿射：page = m·game + t） ----------
      // 实测（开发者工具 2.02.2608080）：部分 gamePage 布局下 canvas 的 getBoundingClientRect
      // 会给出错误原点（报 (0,0)，真实画布在页面 ~(857,89) 处），且页面相对游戏坐标存在 ~0.94
      // 的缩放——纯「偏移」模型在这些场景下所有点击都会偏出画布（曾实测传 (350,72) 游戏收到
      // (-507,-17)）。探针回传的 clientX/clientY 即游戏坐标，是唯一可信的地面真值。策略：
      //   1) attach 时用 rect 做零触摸先验，标记 rect-unverified
      //   2) 第一次真实触摸时自动校验：探针回传与目标一致 → verified；
      //      偏差超容差 → 补一个采样点逐轴拟合仿射，并按新映射重派发本次触摸（自动纠错）
      //   3) rect 不可用（origin=false）时 attach 即双点探针拟合
      //   4) 探针完全无回传 → 兜底偏移（旧行为），结果里标注未校准
      async calibrate({ x, y, mode = "auto", point = null, settleMs = 200 } = {}) {
        this._offset = null;
        this._transform = null;
        await this.installProbe().catch(() => null);
        let raw = null;
        try {
          raw = JSON.parse(await this.eval(LAYOUT_EXPR));
        } catch (e) {
          raw = null;
        }
        const gw = raw && raw.gameW || 414;
        const gh = raw && raw.gameH || 736;
        const setMap = (mx, my, tx, ty, meta) => {
          this._transform = { mx, my, tx, ty };
          this._offset = { x: tx, y: ty };
          this._layout = null;
          this._calibration = { calibrated: true, scale: { x: mx, y: my }, offset: { x: tx, y: ty }, ...meta };
          return this._calibration;
        };
        if (x !== void 0 && y !== void 0) {
          const s = await this._probeTap(x, y, settleMs);
          if (s) return setMap(1, 1, x - s.client.x, y - s.client.y, { source: "tap", samples: [s] });
          return this._fallbackCalibration("\u6307\u5B9A\u70B9\u672A\u83B7\u5F97\u63A2\u9488\u56DE\u4F20");
        }
        if (point && isFinite(point.x) && isFinite(point.y)) {
          const s = await this._probeTap(point.x, point.y, settleMs);
          if (s) return setMap(1, 1, point.x - s.client.x, point.y - s.client.y, { source: "tap", samples: [s] });
          return this._fallbackCalibration("\u6307\u5B9A\u70B9\u672A\u83B7\u5F97\u63A2\u9488\u56DE\u4F20");
        }
        if (raw && raw.rect && raw.rect.origin !== false && mode !== "tap" && mode !== "probe") {
          return setMap(1, 1, raw.rect.x, raw.rect.y, {
            source: "rect-unverified",
            rect: raw.rect,
            note: "\u7531 canvas \u9875\u9762\u77E9\u5F62\u63A8\u5BFC\uFF08\u672A\u9A8C\u8BC1\uFF09\uFF1B\u7B2C\u4E00\u6B21\u89E6\u6478\u65F6\u4F1A\u7528\u63A2\u9488\u56DE\u4F20\u81EA\u52A8\u6821\u9A8C\uFF0C\u504F\u5DEE\u8D85\u5BB9\u5DEE\u5C06\u81EA\u52A8\u62DF\u5408\u4EFF\u5C04\u6620\u5C04\u5E76\u91CD\u6D3E\u53D1"
          });
        }
        const anchors = [
          { x: gw * 0.35, y: gh * 0.35 },
          { x: gw * 0.65, y: gh * 0.65 },
          { x: gw * 0.3, y: gh * 0.7 }
        ];
        let first = null;
        for (const a of anchors) {
          const s = await this._probeTap(a.x, a.y, settleMs);
          if (!s) continue;
          if (!first) {
            first = s;
            continue;
          }
          const fit = fitAffine(first, s);
          if (fit) {
            return setMap(fit.mx, fit.my, fit.tx, fit.ty, {
              source: "probe-affine",
              samples: [first, s],
              note: mode === "probe" ? "\u624B\u52A8\u89E6\u53D1\u7684\u63A2\u9488\u62DF\u5408" : "rect \u539F\u70B9\u4E0D\u53EF\u7528\uFF0C\u63A2\u9488\u62DF\u5408\u4EFF\u5C04\u6620\u5C04"
            });
          }
        }
        if (first) {
          this._transform = null;
          this._offset = null;
          this._calibration = {
            source: "heal-failed",
            calibrated: false,
            samples: [first],
            note: '\u63A2\u9488\u53EA\u6709\u5355\u70B9\u56DE\u4F20\uFF0C\u4E0D\u8DB3\u4EE5\u62DF\u5408\u4EFF\u5C04\u3002\u8BF7\u7528 wxgame_calibrate {action:"set", samples:[\u2026]} \u63D0\u4F9B\u4E24\u7EC4\u4EE5\u4E0A (page, client) \u5B9E\u6D4B\u6837\u672C'
          };
          this._layout = null;
          return this._calibration;
        }
        return this._fallbackCalibration("\u63A2\u9488\u65E0\u56DE\u4F20\uFF08\u5DF2\u91CD\u88C5\u63A2\u9488\u540E\u4ECD\u65E0\u54CD\u5E94\uFF09");
      }
      _fallbackCalibration(note) {
        this._transform = { mx: 1, my: 1, tx: FALLBACK_OFFSET.x, ty: FALLBACK_OFFSET.y };
        this._offset = { ...FALLBACK_OFFSET };
        this._calibration = {
          source: "fallback",
          calibrated: false,
          scale: { x: 1, y: 1 },
          offset: { ...FALLBACK_OFFSET },
          note: note + '\uFF0C\u6682\u6309\u6052\u7B49\u6620\u5C04\uFF08\u5047\u8BBE\u753B\u5E03\u94FA\u6EE1\u9875\u9762\uFF09\u3002\u53EF\u7528 wxgame_calibrate {action:"probe"} \u91CD\u8BD5\uFF0C\u6216 {action:"set"} \u7528\u5916\u90E8\u5B9E\u6D4B\u6837\u672C\u624B\u52A8\u8BBE\u5B9A'
        };
        this._layout = null;
        return this._calibration;
      }
      // 手动设定仿射映射（外部实测样本拟合或直接给 m/t）；reset 清除后下次触摸重新自动校准
      setTransform({ mx, my, tx, ty }, meta = {}) {
        if (![mx, my, tx, ty].every((v) => isFinite(v))) throw new Error("\u4EFF\u5C04\u53C2\u6570\u5FC5\u987B\u662F\u6709\u9650\u6570\u5B57");
        this._transform = { mx, my, tx, ty };
        this._offset = { x: tx, y: ty };
        this._layout = null;
        this._calibration = {
          calibrated: true,
          source: meta.source || "manual",
          scale: { x: mx, y: my },
          offset: { x: tx, y: ty },
          ...meta
        };
        return this._calibration;
      }
      resetCalibration() {
        this._transform = null;
        this._offset = null;
        this._calibration = null;
        this._layout = null;
        return { ok: true, reset: true };
      }
      // 首次动作前自动确保已校准；rect 先验不产生触摸，可安全地隐式调用
      async ensureCalibrated(opts = {}) {
        if (this._calibration && !opts.force) return this._calibration;
        return this.calibrate(opts);
      }
      // ---------- 探针采样与自动纠错 ----------
      // 派发一次点按并等待探针回传：返回 {page, client} 采样；无回传返回 null
      async _probeTap(pageX, pageY, settleMs = 200, opts) {
        const before = await this.state().catch(() => null);
        const baseCount = before && before.probe && before.probe.count || 0;
        await this.cdp.tap(pageX, pageY, opts);
        await sleep(settleMs);
        const after = await this.state().catch(() => null);
        const probe = after && after.probe;
        if (!probe || !probe.lastTouch || (probe.count || 0) <= baseCount) return null;
        return { page: { x: pageX, y: pageY }, client: { x: probe.lastTouch.x, y: probe.lastTouch.y } };
      }
      // 用一次派发结果校验/纠错映射。s1 为该次派发的采样（可为 null），gx/gy 为期望游戏坐标。
      // 返回：'ok'（本次已正确）| 'refit'（已拟合仿射，需重派发）| 'offset'（退化为偏移，需重派发）
      //      | false（探针无回传，不再重试）
      async _healMapping(s1, gx, gy, settleMs = 200) {
        if (!s1) {
          await this.installProbe().catch(() => null);
          if (this._calibration) this._calibration.source = "rect-noecho";
          return false;
        }
        const L = await this.layout();
        const tol = Math.max(6, Math.max(L.gameW, L.gameH) * 0.02);
        const dx = s1.client.x - gx;
        const dy = s1.client.y - gy;
        if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
          this._calibration.source = "rect-verified";
          this._calibration.verified = true;
          this._calibration.error = { x: Math.round(dx * 10) / 10, y: Math.round(dy * 10) / 10 };
          return "ok";
        }
        const anchors = [
          { x: s1.page.x >= 260 ? s1.page.x - 200 : s1.page.x + 200, y: s1.page.y >= 260 ? s1.page.y - 200 : s1.page.y + 200 },
          { x: Math.max(30, s1.page.x - 120), y: Math.max(30, s1.page.y + 150) },
          { x: Math.max(30, s1.page.x + 150), y: Math.max(30, s1.page.y - 120) }
        ];
        for (const p2 of anchors) {
          const s2 = await this._probeTap(Math.max(20, p2.x), Math.max(20, p2.y), settleMs);
          if (!s2) continue;
          const fit = fitAffine(s1, s2);
          if (!fit) continue;
          this._transform = { ...fit };
          this._offset = { x: fit.tx, y: fit.ty };
          this._layout = null;
          this._calibration = {
            calibrated: true,
            source: "probe-affine",
            scale: { x: Math.round(fit.mx * 1e3) / 1e3, y: Math.round(fit.my * 1e3) / 1e3 },
            offset: { x: Math.round(fit.tx), y: Math.round(fit.ty) },
            samples: [s1, s2],
            note: "rect \u5148\u9A8C\u4E0E\u5B9E\u9645\u4E0D\u7B26\uFF0C\u5DF2\u6309\u63A2\u9488\u91C7\u6837\u62DF\u5408\u4EFF\u5C04\u6620\u5C04\uFF08page = m\xB7game + t\uFF09"
          };
          return "refit";
        }
        this._calibration = {
          ...this._calibration || {},
          source: "heal-failed",
          calibrated: false,
          samples: [s1],
          note: '\u4EFF\u5C04\u62DF\u5408\u5931\u8D25\uFF08\u63A2\u9488\u56DE\u4F20\u5DEE\u5F02\u8FC7\u5C0F\u6216\u65E0\u56DE\u4F20\uFF09\uFF0C\u5DF2\u4FDD\u6301\u539F\u6620\u5C04\u672A\u7EA0\u6B63\u3002\u8BF7\u7528 wxgame_calibrate {action:"probe"} \u91CD\u8BD5\uFF0C\u6216\u7528\u5916\u90E8\u5B9E\u6D4B\u6837\u672C {action:"set", samples:[\u2026]} \u624B\u52A8\u8BBE\u5B9A'
        };
        return "failed";
      }
      // drag/longPress 首次派发前的映射纠错（用画布中心做一次探测，不重派发探测点）
      async ensureTapMapping() {
        if (!this._calibration) await this.ensureCalibrated();
        if (!this._calibration || this._calibration.source !== "rect-unverified") return;
        const L = await this.layout();
        const p = this.gameToPage(L.gameW / 2, L.gameH / 2);
        const s1 = await this._probeTap(p.x, p.y);
        await this._healMapping(s1, L.gameW / 2, L.gameH / 2);
      }
      // ---------- 布局 ----------
      async layout({ refresh = false } = {}) {
        if (this._layout && !refresh) return this._layout;
        let raw = null;
        try {
          raw = JSON.parse(await this.eval(LAYOUT_EXPR));
        } catch (e) {
          raw = null;
        }
        let offset = this._offset || FALLBACK_OFFSET;
        if (!isFinite(offset.x) || !isFinite(offset.y)) offset = FALLBACK_OFFSET;
        const t = this._transform || { mx: 1, my: 1, tx: offset.x, ty: offset.y };
        this._layout = {
          gameW: raw && raw.gameW || 414,
          gameH: raw && raw.gameH || 736,
          dpr: raw && raw.dpr || FALLBACK_DPR,
          // offsetX/Y 是仿射的平移分量；有缩放时（scaleX/Y ≠ 1）不能直接「加」使用，统一走 gameToPage
          offsetX: t.tx,
          offsetY: t.ty,
          scaleX: Math.round(t.mx * 1e3) / 1e3,
          scaleY: Math.round(t.my * 1e3) / 1e3,
          canvasRect: raw && raw.rect
        };
        return this._layout;
      }
      // ---------- 截图 ----------
      async screenshot(opts = {}) {
        const buf = await this.cdp.screenshot({ clip: opts.clip });
        const out = opts.scale && opts.scale !== 1 ? resizePng(buf, opts.scale) : buf;
        if (opts.file) this.saveArtifact(opts.file, out);
        return out;
      }
      // 按游戏坐标截取模板（clip 用的是页面 CSS 坐标，和游戏坐标一致）
      async captureTemplate(region, file) {
        return this.screenshot({ clip: region, file });
      }
      // ---------- 触摸 ----------
      async tap(cssX, cssY, opts) {
        await this.cdp.tap(cssX, cssY, opts);
      }
      async drag(from, to, opts) {
        await this.cdp.drag(from, to, opts);
      }
      // 游戏坐标点击/拖拽/长按：经仿射映射转页面坐标派发。
      // rect 先验未验证时，第一次 tap 顺带校验：探针回传与目标不符会自动拟合仿射并重派发本次点击
      async tapGame(gx, gy, opts) {
        await this.ensureCalibrated();
        const p = this.gameToPage(gx, gy);
        if (!this._calibration || this._calibration.source !== "rect-unverified") {
          await this.tap(p.x, p.y, opts);
          return;
        }
        const s1 = await this._probeTap(p.x, p.y, 200, opts);
        const healed = await this._healMapping(s1, gx, gy);
        if (healed === "refit") {
          const p2 = this.gameToPage(gx, gy);
          await this.tap(p2.x, p2.y, opts);
        }
      }
      async dragGame(from, to, opts) {
        await this.ensureCalibrated();
        if (this._calibration && this._calibration.source === "rect-unverified") await this.ensureTapMapping();
        const f = this.gameToPage(from.x, from.y);
        const t = this.gameToPage(to.x, to.y);
        await this.drag(f, t, opts);
      }
      async longPressGame(gx, gy, opts = {}) {
        await this.ensureCalibrated();
        if (this._calibration && this._calibration.source === "rect-unverified") await this.ensureTapMapping();
        const p = this.gameToPage(gx, gy);
        await this.cdp.longPress(p.x, p.y, opts);
      }
      // ---------- 状态 ----------
      // 无参时返回通用状态；传入表达式时按表达式求值（JSON 字符串会自动解析）
      async state(expr) {
        const raw = await this.eval(expr || STATE_EXPR);
        return parseMaybeJSON(raw);
      }
      // ---------- 找图 ----------
      // 返回的 x/y/w/h 均为游戏坐标（与截图坐标一致）；scales 支持多尺度模板重试
      async findImage(template, opts = {}) {
        const tpl = Buffer.isBuffer(template) ? template : fs.readFileSync(template);
        const shot = opts.screen || await this.screenshot();
        const L = await this.layout();
        const found = findTemplate(shot, tpl, { dpr: opts.dpr || L.dpr, scales: opts.scales });
        const threshold = opts.threshold === void 0 ? null : opts.threshold;
        return {
          ...found,
          centerX: found.x + found.w / 2,
          centerY: found.y + found.h / 2,
          matched: threshold === null ? found.score > 0.9 : found.score >= threshold
        };
      }
      // ---------- 断言 / 等待 ----------
      async assertState(expr, message) {
        const ok = await this.eval(expr);
        if (ok !== true) throw new Error("\u72B6\u6001\u65AD\u8A00\u5931\u8D25: " + (message || expr));
        return true;
      }
      // 轮询等待表达式返回 true，超时抛错
      // reprobe：游戏刚重启时执行上下文会重建，附着那一刻选中的可能还是适配层上下文；
      // 每次轮询重新挑选游戏上下文，避免一直在旧上下文里等不到游戏状态
      async waitForExpr(expr, { timeout = 5e3, interval = 100, reprobe = false } = {}) {
        const deadline = Date.now() + timeout;
        let lastError = null;
        for (; ; ) {
          try {
            if (await this.eval(expr) === true) return true;
            lastError = null;
          } catch (e) {
            lastError = e;
          }
          if (reprobe) await this.cdp._probeGameContext().catch(() => null);
          if (Date.now() >= deadline) {
            throw new Error("\u7B49\u5F85\u8D85\u65F6: " + expr + (lastError ? "\uFF08" + lastError.message + "\uFF09" : ""));
          }
          await sleep(interval);
        }
      }
      // ---------- 工具 ----------
      // 解析写入路径并做保护：相对路径禁止 ..，绝对路径需显式开关
      artifactPath(name) {
        return safeWritePath(name, this.artifactsDir);
      }
      saveArtifact(name, buf) {
        const file = this.artifactPath(name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
        this.noteProjectWrite(file);
        return file;
      }
      // 记录「刚往被测工程目录里写了文件」。开发者工具监听工程目录，任何写入都会触发重新编译，
      // 页面约 1.5 秒后重载：之后必须先 settle() 等页面回来
      noteProjectWrite(file) {
        const root = this.projectRoot;
        if (root && file && path.resolve(file).startsWith(path.resolve(root) + path.sep)) this.pendingReloadAt = Date.now();
        return this;
      }
      // 等待写入引发的重新编译结束：页面存活后重新挑选游戏上下文并重装探针（重载后执行上下文是全新的）。
      // 返回 true 表示确实等待过一次重载
      async settle() {
        if (!this.pendingReloadAt) return false;
        const wait = 2600 - (Date.now() - this.pendingReloadAt);
        if (wait > 0) await sleep(wait);
        this.pendingReloadAt = null;
        if (!this.connected) return true;
        this._layout = null;
        let alive = false;
        for (let i = 0; i < 24 && !alive; i++) {
          await this.cdp._probeGameContext().catch(() => null);
          alive = await this.eval("1").then((v) => v === 1, () => false);
          if (!alive) await sleep(500);
        }
        if (alive) {
          await this.installProbe().catch(() => null);
          await this.installRender().catch(() => null);
        }
        return true;
      }
      screenHash(pngBuf) {
        return aHash(pngBuf);
      }
    };
    function safeWritePath(name, baseDir) {
      if (typeof name !== "string" || !name) throw new Error("\u5199\u5165\u6587\u4EF6\u540D\u4E0D\u80FD\u4E3A\u7A7A");
      if (path.isAbsolute(name)) {
        if (process.env.MINIGAME_ALLOW_ABS_PATH !== "1") {
          throw new Error(
            `\u4E0D\u5141\u8BB8\u5199\u5165\u7EDD\u5BF9\u8DEF\u5F84 ${name}\uFF1A\u8BF7\u6539\u7528\u76F8\u5BF9 artifacts \u76EE\u5F55\u7684\u6587\u4EF6\u540D\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF MINIGAME_ALLOW_ABS_PATH=1 \u663E\u5F0F\u5F00\u542F`
          );
        }
        return name;
      }
      if (name.split(/[\\/]+/).includes("..")) throw new Error("\u76F8\u5BF9\u8DEF\u5F84\u4E0D\u80FD\u5305\u542B ..: " + name);
      return path.join(baseDir, name);
    }
    function parseMaybeJSON(value) {
      if (typeof value !== "string") return value;
      try {
        return JSON.parse(value);
      } catch (e) {
        return value;
      }
    }
    module2.exports = { GameDriver, sleep, FALLBACK_OFFSET, parseMaybeJSON, safeWritePath, fitAffine };
  }
});

// lib/autoplay.js
var require_autoplay = __commonJS({
  "lib/autoplay.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { sleep } = require_driver();
    var ANOMALY_COOLDOWN_MS = 3e3;
    var WARN_KINDS = /* @__PURE__ */ new Set(["consoleWarn"]);
    var DEFAULT_GAME_OVER_EXPR = `(() => {
  const d = (typeof GameGlobal !== 'undefined' && GameGlobal.databus) || null
  return d ? !!d.isGameOver : false
})()`;
    var DEFAULT_PLAYER_EXPR = `(() => {
  const m = typeof GameGlobal !== 'undefined' ? GameGlobal.__main : null
  const p = m && m.player
  return p ? { x: p.x, y: p.y, w: p.width, h: p.height } : null
})()`;
    function rand(min, max) {
      return Math.round(min + Math.random() * (max - min));
    }
    var ACTION_PROFILES = {
      generic: { swipeChance: 0.2, longPressChance: 0 },
      shooter: { swipeChance: 0.1, longPressChance: 0 },
      runner: { swipeChance: 0.8, longPressChance: 0 },
      match3: { swipeChance: 0.3, longPressChance: 0 },
      card: { swipeChance: 0.05, longPressChance: 0.1 },
      idle: { swipeChance: 0.05, longPressChance: 0.05 }
    };
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    async function runAutoplay(driver, opts = {}) {
      const seconds = opts.seconds ?? 30;
      const maxGames = opts.maxGames ?? 0;
      const intervalMs = opts.intervalMs ?? 220;
      const gameOverExpr = opts.gameOverExpr || DEFAULT_GAME_OVER_EXPR;
      const playerExpr = opts.playerExpr || DEFAULT_PLAYER_EXPR;
      const stateExpr = opts.stateExpr || null;
      const dragFrom = opts.dragFrom || null;
      const profileName = ACTION_PROFILES[opts.actionProfile] ? opts.actionProfile : "generic";
      const profile = ACTION_PROFILES[profileName];
      const swipeChance = opts.swipeChance === void 0 ? profile.swipeChance : Number(opts.swipeChance);
      const longPressChance = opts.longPressChance === void 0 ? profile.longPressChance : Number(opts.longPressChance);
      const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
      const lpChance = clamp01(longPressChance);
      const swipeEff = Math.min(clamp01(swipeChance), Math.max(0, 1 - lpChance));
      const readState = () => stateExpr ? driver.state(stateExpr) : driver.state();
      const log = opts.onLog || (() => {
      });
      const tracer = opts.tracer || null;
      const resolver = opts.resolver || null;
      const perf = opts.perf || null;
      const invariants = opts.invariants || null;
      const strictWarnings = opts.strictWarnings === true;
      const artifactsDir = driver.artifactsDir;
      const fileBase = `traces/autoplay-${stamp()}`;
      const jsonl = path.join(artifactsDir, fileBase + ".jsonl");
      fs.mkdirSync(path.dirname(jsonl), { recursive: true });
      fs.writeFileSync(jsonl, "");
      const anomalies = [];
      const warnings = [];
      const lastAnomalyAt = /* @__PURE__ */ new Map();
      const record = (type, data = {}) => {
        const ev = { t: (/* @__PURE__ */ new Date()).toISOString(), type, ...data };
        fs.appendFileSync(jsonl, JSON.stringify(ev) + "\n");
        const brief = data.brief ? " \xB7 " + data.brief : "";
        log(`[${ev.t.slice(11, 19)}] ${type}${brief}`);
        return ev;
      };
      const anomaly = async (kind, detail = {}, force = false) => {
        const now = Date.now();
        if (!force && now - (lastAnomalyAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null;
        lastAnomalyAt.set(kind, now);
        const shotName = `shots/anomaly-${kind}-${now}.png`;
        let shotSaved = null;
        try {
          await driver.screenshot({ file: shotName });
          shotSaved = path.join(artifactsDir, shotName);
        } catch (e) {
        }
        const ev = record("anomaly", { kind, ...detail, screenshot: shotSaved });
        anomalies.push(ev);
        return ev;
      };
      const t0 = Date.now();
      let taps = 0;
      let games = 0;
      let maxScore = 0;
      let stateFailures = 0;
      let probeStart = null;
      const offListeners = [];
      const fpsSamples = [];
      let lastFrameSample = null;
      try {
        const L = await driver.layout();
        const startState = await readState() || {};
        probeStart = startState.probe ? startState.probe.count : null;
        record("attach", {
          target: driver.cdp.target.url,
          canvas: `${L.gameW}x${L.gameH}`,
          touchOffset: `${L.offsetX},${L.offsetY}`,
          state: { isGameOver: startState.isGameOver, score: startState.score, frame: startState.frame }
        });
        if (!tracer || tracer.captureCdp !== true) {
          offListeners.push(driver.on("exception", (details) => {
            const text = details.text || details.exception && details.exception.description || "\u672A\u547D\u540D JS \u5F02\u5E38";
            anomaly("js_exception", { brief: String(text).slice(0, 160), url: details.url, line: details.lineNumber });
          }));
          offListeners.push(driver.on("consoleError", (payload) => {
            const text = payload.entry && payload.entry.text || (payload.args || []).map((a) => a.value || a.description || a.type).join(" ");
            anomaly("console_error", { brief: String(text).slice(0, 160) });
          }));
        }
        const play = { x0: 40, x1: L.gameW - 40, y0: 100, y1: L.gameH - 120 };
        const restartPoint = {
          x: opts.restartX === void 0 ? L.gameW / 2 : opts.restartX,
          y: opts.restartY === void 0 ? L.gameH * 0.66 : opts.restartY
        };
        let lastFrame = null;
        let frozenSince = 0;
        let lastScore = null;
        let lastHash = "";
        let sameHash = 0;
        let lastCapture = 0;
        let lastStatus = Date.now();
        const deadline = Date.now() + seconds * 1e3;
        while (Date.now() < deadline && (maxGames === 0 || games < maxGames)) {
          let s;
          try {
            s = await readState();
            if (s === null || typeof s !== "object") s = { value: s };
            stateFailures = 0;
          } catch (e) {
            stateFailures++;
            if (stateFailures >= 5) {
              await anomaly("state_unavailable", { brief: e.message });
              break;
            }
            await sleep(300);
            continue;
          }
          if (tracer) {
            let fresh = [];
            try {
              fresh = await tracer.sync();
            } catch (e) {
              fresh = [];
            }
            for (const ev of fresh) {
              if (WARN_KINDS.has(ev.kind) && !strictWarnings) {
                warnings.push(ev);
                continue;
              }
              await anomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true);
            }
          }
          if (invariants) {
            try {
              const inv = await invariants.check(driver);
              for (const v of inv.violations) {
                await anomaly("invariant_violation", {
                  brief: `${v.message}\uFF08${v.name}\uFF09`,
                  expr: v.expr,
                  severity: v.severity,
                  error: v.error
                });
              }
            } catch (e) {
            }
          }
          if (perf) {
            try {
              await perf.sample(s);
            } catch (e) {
            }
          }
          let isGameOver = typeof s.isGameOver === "boolean" ? s.isGameOver : false;
          if (s.isGameOver === void 0) {
            try {
              isGameOver = await driver.eval(gameOverExpr) === true;
            } catch (e) {
            }
          }
          if (typeof s.score === "number") maxScore = Math.max(maxScore, s.score);
          if (isGameOver) {
            games++;
            lastScore = null;
            frozenSince = 0;
            record("game_over", { games, score: s.score, frame: s.frame, brief: `\u7B2C ${games} \u5C40\u7ED3\u675F\uFF0C\u5F97\u5206 ${s.score}` });
            await driver.tapGame(restartPoint.x, restartPoint.y);
            let ok = false;
            try {
              await driver.waitForExpr(
                `(() => { try { return (${gameOverExpr}) === false } catch (e) { return false } })()`,
                { timeout: 2500 }
              );
              ok = true;
            } catch (e) {
              ok = false;
            }
            taps++;
            record("restart", { ok, scoreBefore: s.score, brief: ok ? "\u5DF2\u91CD\u65B0\u5F00\u59CB" : "\u91CD\u5F00\u672A\u751F\u6548" });
            if (!ok) await anomaly("restart_failed", { scoreBefore: s.score });
            await sleep(300);
            continue;
          }
          if (typeof s.frame === "number") {
            if (lastFrame !== null && s.frame === lastFrame) {
              if (!frozenSince) frozenSince = Date.now();
              else if (Date.now() - frozenSince > 1500) {
                await anomaly("frame_frozen", { frame: s.frame, stuckMs: Date.now() - frozenSince });
                frozenSince = 0;
              }
            } else {
              frozenSince = 0;
            }
            lastFrame = s.frame;
          }
          const frameValue = typeof s.frame === "number" ? s.frame : s && s.render && typeof s.render.frames === "number" ? s.render.frames : null;
          if (frameValue !== null) {
            const nowTs = Date.now();
            if (lastFrameSample && frameValue > lastFrameSample.frame) {
              const fps = (frameValue - lastFrameSample.frame) * 1e3 / Math.max(1, nowTs - lastFrameSample.at);
              if (fps > 0 && fps < 600) fpsSamples.push(fps);
            }
            lastFrameSample = { frame: frameValue, at: nowTs };
          }
          if (typeof s.score === "number") {
            if (lastScore !== null && s.score < lastScore) {
              await anomaly("score_regression", { from: lastScore, to: s.score });
            }
            lastScore = s.score;
          }
          let player = s.player;
          if (!player) {
            try {
              player = await driver.eval(playerExpr);
            } catch (e) {
              player = null;
            }
          }
          const hasPlayer = !!(player && typeof player.x === "number");
          const playerDriven = hasPlayer && (profileName === "generic" || profileName === "shooter" || profileName === "runner");
          const roll = Math.random();
          if (roll < lpChance) {
            const x = rand(play.x0, play.x1);
            const y = rand(play.y0, play.y1);
            await driver.longPressGame(x, y, { holdMs: 600 + rand(0, 400) });
          } else if (playerDriven && dragFrom !== "random" && dragFrom !== "cell") {
            const from = { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 };
            const to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) };
            await driver.dragGame(from, to, { steps: 3, stepMs: 12 });
          } else if (roll < lpChance + swipeEff && (!playerDriven || dragFrom === "player")) {
            const x = rand(play.x0, play.x1);
            let from;
            let to;
            if (dragFrom === "player" && hasPlayer) {
              from = { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 };
              to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) };
            } else if (profileName === "runner" || dragFrom === "random") {
              from = { x, y: play.y1 };
              to = { x, y: play.y0 + rand(0, Math.round((play.y1 - play.y0) / 2)) };
            } else if (profileName === "match3" || dragFrom === "cell") {
              from = { x, y: rand(play.y0, play.y1) };
              to = { x: Math.min(play.x1, x + 80), y: from.y };
            } else {
              from = { x, y: rand(play.y0, play.y1) };
              to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) };
            }
            await driver.dragGame(from, to, { steps: 3, stepMs: 12 });
          } else {
            await driver.tapGame(rand(play.x0, play.x1), rand(play.y0, play.y1));
          }
          taps++;
          if (Date.now() - lastCapture >= 1e3) {
            lastCapture = Date.now();
            try {
              const shot = await driver.screenshot();
              const h = driver.screenHash(shot);
              if (h.mean < 8 && h.std < 5) await anomaly("black_screen", { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) });
              else if (h.mean > 247 && h.std < 5) await anomaly("white_screen", { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) });
              if (h.hash === lastHash) {
                sameHash++;
                if (sameHash >= 8) {
                  await anomaly("screen_frozen", { unchangedSamples: sameHash });
                  sameHash = 0;
                }
              } else {
                sameHash = 0;
                lastHash = h.hash;
              }
            } catch (e) {
              await anomaly("screenshot_failed", { brief: e.message });
            }
          }
          if (Date.now() - lastStatus >= 5e3) {
            lastStatus = Date.now();
            record("status", {
              brief: `score=${s.score} frame=${s.frame} \u5C40\u6570=${games}`
            });
          }
          await sleep(intervalMs);
        }
      } catch (e) {
        await anomaly("fatal", { brief: e.message });
      } finally {
        for (const off of offListeners) {
          try {
            off();
          } catch (e) {
          }
        }
        let endState = null;
        try {
          endState = await readState();
        } catch (e) {
        }
        if (endState) {
          const probeDelta = probeStart === null || !endState.probe ? null : endState.probe.count - probeStart;
          if (probeDelta === 0 && taps > 5) {
            await anomaly("touch_not_received", { taps, probeDelta });
          }
        }
        let enriched = anomalies;
        if (resolver) {
          try {
            enriched = await resolver.resolveAnomalies(anomalies);
          } catch (e) {
            enriched = anomalies;
          }
        }
        const fpsAvg = fpsSamples.length ? Math.round(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length * 10) / 10 : null;
        let performance = { fpsAvg, fpsSamples: fpsSamples.length };
        if (perf) {
          try {
            const ps = perf.summary();
            performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg };
          } catch (e) {
          }
        }
        const summary = {
          at: (/* @__PURE__ */ new Date()).toISOString(),
          mode: "autoplay",
          actionProfile: profileName,
          target: driver.cdp.target.url,
          durationMs: Date.now() - t0,
          taps,
          games,
          maxScore,
          finalScore: endState ? endState.score : null,
          finalFrame: endState ? endState.frame : null,
          anomalyKinds: [...new Set(enriched.map((a) => a.kind))],
          anomalyCount: enriched.length,
          warningCount: warnings.length,
          warnings: warnings.slice(0, 30),
          performance,
          reproduce: `wxgame_attach \u2192 wxgame_autoplay {seconds:${seconds}}`,
          jsonl
        };
        if (tracer) summary.trace = tracer.all();
        fs.appendFileSync(jsonl, JSON.stringify({ t: (/* @__PURE__ */ new Date()).toISOString(), type: "summary", ...summary }) + "\n");
        return { ...summary, anomalies: enriched };
      }
    }
    module2.exports = { runAutoplay, DEFAULT_GAME_OVER_EXPR, DEFAULT_PLAYER_EXPR };
  }
});

// lib/tracer.js
var require_tracer = __commonJS({
  "lib/tracer.js"(exports2, module2) {
    var INSTALL_TRACE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const T = G.__autoTestTrace || (G.__autoTestTrace = {
    events: [], net: [], seq: 0, installed: false, installedAt: Date.now()
  })
  // \u7248\u672C\u53F7\u7528\u4E8E\u5347\u7EA7\u573A\u666F\uFF1A\u65E7\u7248\u63A2\u9488\u5DF2\u5B89\u88C5\u65F6\u91CD\u65B0\u8865\u9F50\u65B0\u589E\u94A9\u5B50
  const TRACE_VERSION = 4
  if (T.installed && T.version === TRACE_VERSION) return JSON.stringify({ ok: true, installed: true, seq: T.seq })
  T.installed = true
  T.version = TRACE_VERSION
  T.installedAt = Date.now()
  const push = (kind, data) => {
    T.seq += 1
    const ev = { seq: T.seq, kind: kind, t: Date.now() }
    if (data) for (const k in data) ev[k] = data[k]
    T.events.push(ev)
    if (T.events.length > 300) T.events.shift()
  }
  try {
    if (typeof wx !== 'undefined' && wx.onError) {
      wx.onError((res) => {
        let message = ''
        let stack = ''
        if (res && typeof res === 'object') {
          message = res.message || ''
          stack = res.stack || ''
        } else {
          message = String(res)
        }
        push('onError', { message: message, stack: stack })
      })
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && wx.onUnhandledRejection) {
      wx.onUnhandledRejection((res) => {
        const reason = res && res.reason
        let message = ''
        let stack = ''
        if (reason && typeof reason === 'object') {
          message = reason.message || String(reason)
          stack = reason.stack || ''
        } else {
          message = String(reason)
        }
        push('unhandledRejection', { message: message, stack: stack })
      })
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && wx.onMemoryWarning) {
      wx.onMemoryWarning((res) => {
        push('memoryWarning', { level: res && res.level })
      })
    }
  } catch (e) {}
  // console.warn\uFF1A\u9ED8\u8BA4\u53EA\u8BB0\u5F55\u4E0D\u5224\u5931\u8D25\uFF0C\u7531 strictWarnings \u51B3\u5B9A\u662F\u5426\u8BA1\u5165\u5931\u8D25
  try {
    if (typeof console !== 'undefined' && console.warn) {
      const origWarn = console.warn
      console.warn = function () {
        try {
          const text = Array.prototype.map
            .call(arguments, (a) => {
              if (a instanceof Error) return a.message
              if (a && typeof a === 'object') {
                try { return JSON.stringify(a) } catch (e) { return String(a) }
              }
              return String(a)
            })
            .join(' ')
          push('consoleWarn', { message: text })
        } catch (e) {}
        return origWarn.apply(console, arguments)
      }
    }
  } catch (e) {}
  // \u56FE\u7247\u8D44\u6E90\u52A0\u8F7D\u5931\u8D25\uFF1A\u62E6\u622A onerror \u8D4B\u503C\uFF0C\u4FDD\u7559\u6E38\u620F\u539F\u6709\u56DE\u8C03
  try {
    if (typeof wx !== 'undefined' && typeof wx.createImage === 'function') {
      const origCreateImage = wx.createImage
      wx.createImage = function () {
        const img = origCreateImage.apply(wx, arguments)
        try {
          let userHandler = null
          Object.defineProperty(img, 'onerror', {
            configurable: true,
            get() { return userHandler },
            set(fn) {
              userHandler = typeof fn === 'function'
                ? function (ev) {
                    push('resourceError', { url: img && img.src, message: 'image load failed' })
                    try { return fn.call(img, ev) } catch (e) {}
                  }
                : fn
            }
          })
        } catch (e) {}
        // \u515C\u5E95\uFF1A\u90E8\u5206\u5185\u6838\u4E0D\u89E6\u53D1\u88AB\u8D4B\u503C\u7684 onerror\uFF0C\u7528\u4E8B\u4EF6\u76D1\u542C\u8865\u4E00\u5C42
        try {
          if (typeof img.addEventListener === 'function') {
            img.addEventListener('error', function () {
              push('resourceError', { url: img && img.src, message: 'image load failed (event)' })
            })
          }
        } catch (e) {}
        return img
      }
    }
  } catch (e) {}
  // \u97F3\u9891\u64AD\u653E\u5931\u8D25
  try {
    if (typeof wx !== 'undefined' && typeof wx.createInnerAudioContext === 'function') {
      const origAudio = wx.createInnerAudioContext
      wx.createInnerAudioContext = function () {
        const ctx = origAudio.apply(wx, arguments)
        try {
          if (ctx && typeof ctx.onError === 'function') {
            const origOnError = ctx.onError
            ctx.onError = function (fn) {
              return origOnError.call(ctx, function (err) {
                push('audioError', { url: ctx.src, error: String((err && err.errMsg) || err) })
                try { if (typeof fn === 'function') return fn(err) } catch (e) {}
              })
            }
          }
        } catch (e) {}
        return ctx
      }
    }
  } catch (e) {}
  // \u672C\u5730\u5B58\u50A8\u5F02\u5E38\uFF1A\u540C\u6B65\u63A5\u53E3\u629B\u9519\u65F6\u8BB0\u5F55\u5E76\u7EE7\u7EED\u629B\u51FA\uFF0C\u4FDD\u6301\u6E38\u620F\u539F\u884C\u4E3A
  try {
    if (typeof wx !== 'undefined') {
      const wrapSync = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function () {
          try {
            return orig.apply(wx, arguments)
          } catch (err) {
            push('storageError', { api: name, error: String((err && err.message) || err) })
            throw err
          }
        }
      }
      wrapSync('getStorageSync')
      wrapSync('setStorageSync')
      wrapSync('removeStorageSync')
      const wrapAsync = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function (opts) {
          if (opts && typeof opts === 'object') {
            const oldFail = opts.fail
            opts.fail = function (err) {
              push('storageError', { api: name, error: String((err && err.errMsg) || err) })
              try { if (typeof oldFail === 'function') return oldFail(err) } catch (e) {}
            }
          }
          return orig.apply(wx, arguments)
        }
      }
      wrapAsync('setStorage')
      wrapAsync('getStorage')
    }
  } catch (e) {}
  // \u5E7F\u544A\u7EC4\u4EF6\u9519\u8BEF
  try {
    if (typeof wx !== 'undefined') {
      const wrapAd = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function () {
          const ad = orig.apply(wx, arguments)
          try {
            if (ad && typeof ad.onError === 'function') {
              const origOnError = ad.onError
              ad.onError = function (fn) {
                return origOnError.call(ad, function (err) {
                  push('adError', { api: name, error: String((err && err.errMsg) || err) })
                  try { if (typeof fn === 'function') return fn(err) } catch (e) {}
                })
              }
            }
          } catch (e) {}
          return ad
        }
      }
      wrapAd('createBannerAd')
      wrapAd('createRewardedVideoAd')
      wrapAd('createInterstitialAd')
    }
  } catch (e) {}
  // \u767B\u5F55\u5931\u8D25\u6216\u672A\u8FD4\u56DE code
  try {
    if (typeof wx !== 'undefined' && typeof wx.login === 'function') {
      const origLogin = wx.login
      wx.login = function (opts) {
        if (opts && typeof opts === 'object') {
          const oldSuccess = opts.success
          const oldFail = opts.fail
          opts.success = function (res) {
            if (!res || !res.code) push('loginError', { error: 'login success \u4F46\u672A\u8FD4\u56DE code' })
            try { if (typeof oldSuccess === 'function') return oldSuccess(res) } catch (e) {}
          }
          opts.fail = function (err) {
            push('loginError', { error: String((err && err.errMsg) || err) })
            try { if (typeof oldFail === 'function') return oldFail(err) } catch (e) {}
          }
        }
        return origLogin.apply(wx, arguments)
      }
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && typeof wx.request === 'function') {
      const origRequest = wx.request
      wx.request = function (opts) {
        const rec = { url: opts && opts.url, method: (opts && opts.method) || 'GET', t: Date.now(), status: null, ok: false }
        T.net.push(rec)
        if (T.net.length > 100) T.net.shift()
        if (opts && typeof opts === 'object') {
          const oldComplete = opts.complete
          const oldFail = opts.fail
          opts.complete = function (res) {
            rec.status = res && res.statusCode
            rec.ok = !!(rec.status >= 200 && rec.status < 400)
            rec.dur = Date.now() - rec.t
            if (!rec.ok) push('networkError', { url: rec.url, status: rec.status, dur: rec.dur })
            if (typeof oldComplete === 'function') {
              try { oldComplete(res) } catch (e) {}
            }
          }
          if (typeof oldFail === 'function') {
            opts.fail = function (err) {
              rec.error = String((err && err.errMsg) || err)
              rec.ok = false
              rec.dur = Date.now() - rec.t
              push('networkFail', { url: rec.url, error: rec.error })
              try { oldFail(err) } catch (e) {}
            }
          }
        }
        return origRequest.apply(wx, arguments)
      }
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && typeof wx.connectSocket === 'function') {
      const origSocket = wx.connectSocket
      wx.connectSocket = function (opts) {
        const rec = { url: opts && opts.url, t: Date.now(), type: 'socket' }
        T.net.push(rec)
        if (T.net.length > 100) T.net.shift()
        const sock = origSocket.apply(wx, arguments)
        try {
          if (sock && sock.onError) {
            sock.onError((err) => push('socketError', { url: rec.url, error: String((err && err.errMsg) || err) }))
          }
        } catch (e) {}
        return sock
      }
    }
  } catch (e) {}
  return JSON.stringify({ ok: true, installed: true, seq: T.seq })
})()`;
    var READ_TRACE_EXPR = `(() => {
  const T = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestTrace : null
  if (!T) return JSON.stringify({ ok: false, events: [], net: [] })
  return JSON.stringify({ ok: true, events: T.events || [], net: T.net || [], seq: T.seq || 0 })
})()`;
    function parseStackText(text) {
      const frames = [];
      if (!text) return frames;
      const re = /at\s+(?:(.+?)\s+\()?([^\s()]+):(\d+):(\d+)\)?/g;
      let m;
      while (m = re.exec(text)) {
        frames.push({
          functionName: (m[1] || "").trim(),
          url: m[2],
          line: Number(m[3]),
          column: Number(m[4]),
          lineBase: 0
        });
      }
      return frames;
    }
    function normalizeText(text) {
      return String(text || "").replace(/https?:\/\/[^\s)]+:\d+:\d+/g, "<url>").replace(/:\d+:\d+/g, ":<loc>").slice(0, 400);
    }
    function basename(u) {
      if (!u) return "";
      const s = String(u).split("?")[0];
      const i = s.lastIndexOf("/");
      return i >= 0 ? s.slice(i + 1) : s;
    }
    var Tracer = class {
      constructor(driver, opts = {}) {
        this.driver = driver;
        this.captureCdp = opts.captureCdp === true;
        this.maxEvents = opts.maxEvents || 500;
        this._lastSeq = 0;
        this._cdpQueue = [];
        this._events = [];
        this._byFp = /* @__PURE__ */ new Map();
        this._offs = [];
        this.running = false;
        this.startedAt = null;
      }
      async start() {
        await this.driver.eval(INSTALL_TRACE_EXPR).catch(() => null);
        try {
          const buf = await this.driver.eval(READ_TRACE_EXPR);
          const data = buf ? JSON.parse(buf) : null;
          if (data && typeof data.seq === "number") this._lastSeq = data.seq;
        } catch (e) {
        }
        if (this.captureCdp) {
          this._offs.push(this.driver.on("exception", (details) => {
            this._cdpQueue.push(this._fromCdpException(details));
          }));
          this._offs.push(this.driver.on("consoleError", (payload) => {
            this._cdpQueue.push(this._fromCdpConsole(payload));
          }));
        }
        this.running = true;
        this.startedAt = (/* @__PURE__ */ new Date()).toISOString();
        return { started: true, cdp: this.captureCdp };
      }
      _fromCdpException(details) {
        const d = details || {};
        const ex = d.exception || {};
        const frames = (d.stackTrace && d.stackTrace.callFrames || []).map((f) => ({
          functionName: f.functionName || "",
          url: f.url || "",
          line: f.lineNumber,
          column: f.columnNumber,
          lineBase: 0
        }));
        return {
          kind: "jsException",
          message: ex.description || d.text || "\u672A\u6355\u83B7\u5F02\u5E38",
          stack: ex.description || "",
          frames,
          url: d.url,
          line: d.lineNumber,
          column: d.columnNumber,
          raw: d
        };
      }
      _fromCdpConsole(payload) {
        const p = payload || {};
        if (p.entry) {
          const st2 = p.entry.stackTrace;
          const frames2 = (st2 && st2.callFrames || []).map((f) => ({
            functionName: f.functionName || "",
            url: f.url || "",
            line: f.lineNumber,
            column: f.columnNumber,
            lineBase: 0
          }));
          return {
            kind: "consoleError",
            message: p.entry.text || "",
            stack: "",
            frames: frames2,
            url: frames2[0] && frames2[0].url || p.entry.url,
            line: frames2[0] ? frames2[0].line : p.entry.lineNumber,
            raw: p.entry
          };
        }
        const text = (p.args || []).map((a) => a && (a.value !== void 0 ? a.value : a.description || a.type) || "").join(" ");
        const st = p.stackTrace;
        const frames = (st && st.callFrames || []).map((f) => ({
          functionName: f.functionName || "",
          url: f.url || "",
          line: f.lineNumber,
          column: f.columnNumber,
          lineBase: 0
        }));
        return {
          kind: "consoleError",
          message: text,
          stack: "",
          frames,
          url: frames[0] && frames[0].url || null,
          line: frames[0] ? frames[0].line : null,
          raw: p
        };
      }
      _normalize(ev) {
        const rawMessage = ev.message || "";
        let stack = ev.stack || "";
        let frames = ev.frames && ev.frames.length ? ev.frames : parseStackText(stack);
        if (!frames.length && rawMessage) {
          const fromMsg = parseStackText(rawMessage);
          if (fromMsg.length) {
            frames = fromMsg;
            if (!stack) stack = rawMessage;
          }
        }
        const cut = rawMessage.indexOf("\n    at ");
        const message = cut > 0 ? rawMessage.slice(0, cut).trim() : rawMessage;
        const first = frames[0] || null;
        return {
          kind: ev.kind,
          at: ev.at || new Date(ev.t || Date.now()).toISOString(),
          message,
          stack,
          frames,
          url: ev.url || first && first.url || null,
          line: ev.line !== void 0 ? ev.line : first ? first.line : null,
          column: ev.column !== void 0 ? ev.column : first ? first.column : null,
          network: ev.kind === "networkError" || ev.kind === "networkFail" || ev.kind === "socketError" ? { url: ev.url, status: ev.status, error: ev.error } : null,
          mem: ev.kind === "memoryWarning" ? { level: ev.level } : null,
          count: 1,
          firstAt: ev.at || new Date(ev.t || Date.now()).toISOString(),
          lastAt: ev.at || new Date(ev.t || Date.now()).toISOString(),
          raw: ev.raw || null
        };
      }
      _fingerprint(ev) {
        const f = ev.frames && ev.frames[0] || {};
        return [
          ev.kind,
          normalizeText(ev.message).replace(/\s+/g, " ").trim(),
          basename(f.url || ev.url || ""),
          f.functionName || "",
          f.line === void 0 || f.line === null ? "" : f.line
        ].join("|");
      }
      _ingest(raw) {
        const ev = this._normalize(raw);
        const key = (s) => normalizeText(s).replace(/\s+/g, " ").trim();
        const evKey = key(ev.message);
        if (ev.kind === "consoleError" && evKey) {
          const dup = this._events.find(
            (o) => (o.kind === "onError" || o.kind === "jsException" || o.kind === "unhandledRejection") && (key(o.stack).includes(evKey) || key(o.message).includes(evKey) || evKey.includes(key(o.message)))
          );
          if (dup) {
            dup.count += 1;
            dup.lastAt = ev.lastAt;
            return { event: dup, isNew: false };
          }
        }
        if ((ev.kind === "onError" || ev.kind === "jsException" || ev.kind === "unhandledRejection") && evKey) {
          const idx = this._events.findIndex(
            (o) => o.kind === "consoleError" && key(o.message) && (evKey.includes(key(o.message)) || key(o.message).includes(evKey))
          );
          if (idx >= 0) {
            const [removed] = this._events.splice(idx, 1);
            this._byFp.delete(this._fingerprint(removed));
          }
        }
        const fp = this._fingerprint(ev);
        const old = this._byFp.get(fp);
        if (old) {
          old.count += 1;
          old.lastAt = ev.lastAt;
          return { event: old, isNew: false };
        }
        this._byFp.set(fp, ev);
        this._events.push(ev);
        if (this._events.length > this.maxEvents) {
          const drop = this._events.shift();
          this._byFp.delete(this._fingerprint(drop));
        }
        return { event: ev, isNew: true };
      }
      // 拉取新增事件（注入缓冲 + CDP 队列），只返回首次出现的事件
      async sync() {
        const fresh = [];
        try {
          const buf = await this.driver.eval(READ_TRACE_EXPR);
          const data = buf ? JSON.parse(buf) : null;
          if (data && data.ok) {
            for (const ev of data.events || []) {
              if (ev.seq > this._lastSeq) {
                this._lastSeq = ev.seq;
                const r = this._ingest(ev);
                if (r.isNew) fresh.push(r.event);
              }
            }
          } else {
            const r = await this.driver.eval(INSTALL_TRACE_EXPR).catch(() => null);
            if (r) {
              try {
                const info = JSON.parse(r);
                if (info && info.ok) this._lastSeq = 0;
              } catch (e) {
              }
            }
          }
        } catch (e) {
        }
        const queue = this._cdpQueue;
        this._cdpQueue = [];
        for (const raw of queue) {
          if (!raw) continue;
          const r = this._ingest(raw);
          if (r.isNew) fresh.push(r.event);
        }
        return fresh;
      }
      all() {
        return this._events.slice();
      }
      stats() {
        return {
          total: this._events.length,
          byKind: this._events.reduce((acc, e) => {
            acc[e.kind] = (acc[e.kind] || 0) + e.count;
            return acc;
          }, {}),
          startedAt: this.startedAt,
          running: this.running
        };
      }
      async stop() {
        this.running = false;
        const tail = await this.sync().catch(() => []);
        for (const off of this._offs) {
          try {
            off();
          } catch (e) {
          }
        }
        this._offs = [];
        return { events: this.all(), stats: this.stats(), tail };
      }
      async reset() {
        this._lastSeq = 0;
        this._events = [];
        this._byFp.clear();
        this._cdpQueue = [];
        try {
          await this.driver.eval(`(() => {
        const T = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestTrace : null
        if (T) { T.events = []; T.net = []; T.seq = 0 }
        return true
      })()`);
        } catch (e) {
        }
        return { ok: true };
      }
    };
    module2.exports = { Tracer, parseStackText, INSTALL_TRACE_EXPR, READ_TRACE_EXPR };
  }
});

// node_modules/source-map/lib/base64.js
var require_base64 = __commonJS({
  "node_modules/source-map/lib/base64.js"(exports2) {
    var intToCharMap = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("");
    exports2.encode = function(number) {
      if (0 <= number && number < intToCharMap.length) {
        return intToCharMap[number];
      }
      throw new TypeError("Must be between 0 and 63: " + number);
    };
  }
});

// node_modules/source-map/lib/base64-vlq.js
var require_base64_vlq = __commonJS({
  "node_modules/source-map/lib/base64-vlq.js"(exports2) {
    var base64 = require_base64();
    var VLQ_BASE_SHIFT = 5;
    var VLQ_BASE = 1 << VLQ_BASE_SHIFT;
    var VLQ_BASE_MASK = VLQ_BASE - 1;
    var VLQ_CONTINUATION_BIT = VLQ_BASE;
    function toVLQSigned(aValue) {
      return aValue < 0 ? (-aValue << 1) + 1 : (aValue << 1) + 0;
    }
    exports2.encode = function base64VLQ_encode(aValue) {
      let encoded = "";
      let digit;
      let vlq = toVLQSigned(aValue);
      do {
        digit = vlq & VLQ_BASE_MASK;
        vlq >>>= VLQ_BASE_SHIFT;
        if (vlq > 0) {
          digit |= VLQ_CONTINUATION_BIT;
        }
        encoded += base64.encode(digit);
      } while (vlq > 0);
      return encoded;
    };
  }
});

// node_modules/source-map/lib/url.js
var require_url = __commonJS({
  "node_modules/source-map/lib/url.js"(exports2, module2) {
    "use strict";
    module2.exports = typeof URL === "function" ? URL : require("url").URL;
  }
});

// node_modules/source-map/lib/util.js
var require_util = __commonJS({
  "node_modules/source-map/lib/util.js"(exports2) {
    var URL2 = require_url();
    function getArg(aArgs, aName, aDefaultValue) {
      if (aName in aArgs) {
        return aArgs[aName];
      } else if (arguments.length === 3) {
        return aDefaultValue;
      }
      throw new Error('"' + aName + '" is a required argument.');
    }
    exports2.getArg = getArg;
    var supportsNullProto = (function() {
      const obj = /* @__PURE__ */ Object.create(null);
      return !("__proto__" in obj);
    })();
    function identity(s) {
      return s;
    }
    function toSetString(aStr) {
      if (isProtoString(aStr)) {
        return "$" + aStr;
      }
      return aStr;
    }
    exports2.toSetString = supportsNullProto ? identity : toSetString;
    function fromSetString(aStr) {
      if (isProtoString(aStr)) {
        return aStr.slice(1);
      }
      return aStr;
    }
    exports2.fromSetString = supportsNullProto ? identity : fromSetString;
    function isProtoString(s) {
      if (!s) {
        return false;
      }
      const length = s.length;
      if (length < 9) {
        return false;
      }
      if (s.charCodeAt(length - 1) !== 95 || s.charCodeAt(length - 2) !== 95 || s.charCodeAt(length - 3) !== 111 || s.charCodeAt(length - 4) !== 116 || s.charCodeAt(length - 5) !== 111 || s.charCodeAt(length - 6) !== 114 || s.charCodeAt(length - 7) !== 112 || s.charCodeAt(length - 8) !== 95 || s.charCodeAt(length - 9) !== 95) {
        return false;
      }
      for (let i = length - 10; i >= 0; i--) {
        if (s.charCodeAt(i) !== 36) {
          return false;
        }
      }
      return true;
    }
    function strcmp(aStr1, aStr2) {
      if (aStr1 === aStr2) {
        return 0;
      }
      if (aStr1 === null) {
        return 1;
      }
      if (aStr2 === null) {
        return -1;
      }
      if (aStr1 > aStr2) {
        return 1;
      }
      return -1;
    }
    function compareByGeneratedPositionsInflated(mappingA, mappingB) {
      let cmp = mappingA.generatedLine - mappingB.generatedLine;
      if (cmp !== 0) {
        return cmp;
      }
      cmp = mappingA.generatedColumn - mappingB.generatedColumn;
      if (cmp !== 0) {
        return cmp;
      }
      cmp = strcmp(mappingA.source, mappingB.source);
      if (cmp !== 0) {
        return cmp;
      }
      cmp = mappingA.originalLine - mappingB.originalLine;
      if (cmp !== 0) {
        return cmp;
      }
      cmp = mappingA.originalColumn - mappingB.originalColumn;
      if (cmp !== 0) {
        return cmp;
      }
      return strcmp(mappingA.name, mappingB.name);
    }
    exports2.compareByGeneratedPositionsInflated = compareByGeneratedPositionsInflated;
    function parseSourceMapInput(str) {
      return JSON.parse(str.replace(/^\)]}'[^\n]*\n/, ""));
    }
    exports2.parseSourceMapInput = parseSourceMapInput;
    var PROTOCOL = "http:";
    var PROTOCOL_AND_HOST = `${PROTOCOL}//host`;
    function createSafeHandler(cb) {
      return (input) => {
        const type = getURLType(input);
        const base = buildSafeBase(input);
        const url = new URL2(input, base);
        cb(url);
        const result = url.toString();
        if (type === "absolute") {
          return result;
        } else if (type === "scheme-relative") {
          return result.slice(PROTOCOL.length);
        } else if (type === "path-absolute") {
          return result.slice(PROTOCOL_AND_HOST.length);
        }
        return computeRelativeURL(base, result);
      };
    }
    function withBase(url, base) {
      return new URL2(url, base).toString();
    }
    function buildUniqueSegment(prefix, str) {
      let id = 0;
      do {
        const ident = prefix + id++;
        if (str.indexOf(ident) === -1) return ident;
      } while (true);
    }
    function buildSafeBase(str) {
      const maxDotParts = str.split("..").length - 1;
      const segment = buildUniqueSegment("p", str);
      let base = `${PROTOCOL_AND_HOST}/`;
      for (let i = 0; i < maxDotParts; i++) {
        base += `${segment}/`;
      }
      return base;
    }
    var ABSOLUTE_SCHEME = /^[A-Za-z0-9\+\-\.]+:/;
    function getURLType(url) {
      if (url[0] === "/") {
        if (url[1] === "/") return "scheme-relative";
        return "path-absolute";
      }
      return ABSOLUTE_SCHEME.test(url) ? "absolute" : "path-relative";
    }
    function computeRelativeURL(rootURL, targetURL) {
      if (typeof rootURL === "string") rootURL = new URL2(rootURL);
      if (typeof targetURL === "string") targetURL = new URL2(targetURL);
      const targetParts = targetURL.pathname.split("/");
      const rootParts = rootURL.pathname.split("/");
      if (rootParts.length > 0 && !rootParts[rootParts.length - 1]) {
        rootParts.pop();
      }
      while (targetParts.length > 0 && rootParts.length > 0 && targetParts[0] === rootParts[0]) {
        targetParts.shift();
        rootParts.shift();
      }
      const relativePath = rootParts.map(() => "..").concat(targetParts).join("/");
      return relativePath + targetURL.search + targetURL.hash;
    }
    var ensureDirectory = createSafeHandler((url) => {
      url.pathname = url.pathname.replace(/\/?$/, "/");
    });
    var trimFilename = createSafeHandler((url) => {
      url.href = new URL2(".", url.toString()).toString();
    });
    var normalize = createSafeHandler((url) => {
    });
    exports2.normalize = normalize;
    function join(aRoot, aPath) {
      const pathType = getURLType(aPath);
      const rootType = getURLType(aRoot);
      aRoot = ensureDirectory(aRoot);
      if (pathType === "absolute") {
        return withBase(aPath, void 0);
      }
      if (rootType === "absolute") {
        return withBase(aPath, aRoot);
      }
      if (pathType === "scheme-relative") {
        return normalize(aPath);
      }
      if (rootType === "scheme-relative") {
        return withBase(aPath, withBase(aRoot, PROTOCOL_AND_HOST)).slice(
          PROTOCOL.length
        );
      }
      if (pathType === "path-absolute") {
        return normalize(aPath);
      }
      if (rootType === "path-absolute") {
        return withBase(aPath, withBase(aRoot, PROTOCOL_AND_HOST)).slice(
          PROTOCOL_AND_HOST.length
        );
      }
      const base = buildSafeBase(aPath + aRoot);
      const newPath = withBase(aPath, withBase(aRoot, base));
      return computeRelativeURL(base, newPath);
    }
    exports2.join = join;
    function relative(rootURL, targetURL) {
      const result = relativeIfPossible(rootURL, targetURL);
      return typeof result === "string" ? result : normalize(targetURL);
    }
    exports2.relative = relative;
    function relativeIfPossible(rootURL, targetURL) {
      const urlType = getURLType(rootURL);
      if (urlType !== getURLType(targetURL)) {
        return null;
      }
      const base = buildSafeBase(rootURL + targetURL);
      const root = new URL2(rootURL, base);
      const target = new URL2(targetURL, base);
      try {
        new URL2("", target.toString());
      } catch (err) {
        return null;
      }
      if (target.protocol !== root.protocol || target.user !== root.user || target.password !== root.password || target.hostname !== root.hostname || target.port !== root.port) {
        return null;
      }
      return computeRelativeURL(root, target);
    }
    function computeSourceURL(sourceRoot, sourceURL, sourceMapURL) {
      if (sourceRoot && getURLType(sourceURL) === "path-absolute") {
        sourceURL = sourceURL.replace(/^\//, "");
      }
      let url = normalize(sourceURL || "");
      if (sourceRoot) url = join(sourceRoot, url);
      if (sourceMapURL) url = join(trimFilename(sourceMapURL), url);
      return url;
    }
    exports2.computeSourceURL = computeSourceURL;
  }
});

// node_modules/source-map/lib/array-set.js
var require_array_set = __commonJS({
  "node_modules/source-map/lib/array-set.js"(exports2) {
    var ArraySet = class _ArraySet {
      constructor() {
        this._array = [];
        this._set = /* @__PURE__ */ new Map();
      }
      /**
       * Static method for creating ArraySet instances from an existing array.
       */
      static fromArray(aArray, aAllowDuplicates) {
        const set = new _ArraySet();
        for (let i = 0, len = aArray.length; i < len; i++) {
          set.add(aArray[i], aAllowDuplicates);
        }
        return set;
      }
      /**
       * Return how many unique items are in this ArraySet. If duplicates have been
       * added, than those do not count towards the size.
       *
       * @returns Number
       */
      size() {
        return this._set.size;
      }
      /**
       * Add the given string to this set.
       *
       * @param String aStr
       */
      add(aStr, aAllowDuplicates) {
        const isDuplicate = this.has(aStr);
        const idx = this._array.length;
        if (!isDuplicate || aAllowDuplicates) {
          this._array.push(aStr);
        }
        if (!isDuplicate) {
          this._set.set(aStr, idx);
        }
      }
      /**
       * Is the given string a member of this set?
       *
       * @param String aStr
       */
      has(aStr) {
        return this._set.has(aStr);
      }
      /**
       * What is the index of the given string in the array?
       *
       * @param String aStr
       */
      indexOf(aStr) {
        const idx = this._set.get(aStr);
        if (idx >= 0) {
          return idx;
        }
        throw new Error('"' + aStr + '" is not in the set.');
      }
      /**
       * What is the element at the given index?
       *
       * @param Number aIdx
       */
      at(aIdx) {
        if (aIdx >= 0 && aIdx < this._array.length) {
          return this._array[aIdx];
        }
        throw new Error("No element indexed by " + aIdx);
      }
      /**
       * Returns the array representation of this set (which has the proper indices
       * indicated by indexOf). Note that this is a copy of the internal array used
       * for storing the members so that no one can mess with internal state.
       */
      toArray() {
        return this._array.slice();
      }
    };
    exports2.ArraySet = ArraySet;
  }
});

// node_modules/source-map/lib/mapping-list.js
var require_mapping_list = __commonJS({
  "node_modules/source-map/lib/mapping-list.js"(exports2) {
    var util = require_util();
    function generatedPositionAfter(mappingA, mappingB) {
      const lineA = mappingA.generatedLine;
      const lineB = mappingB.generatedLine;
      const columnA = mappingA.generatedColumn;
      const columnB = mappingB.generatedColumn;
      return lineB > lineA || lineB == lineA && columnB >= columnA || util.compareByGeneratedPositionsInflated(mappingA, mappingB) <= 0;
    }
    var MappingList = class {
      constructor() {
        this._array = [];
        this._sorted = true;
        this._last = { generatedLine: -1, generatedColumn: 0 };
      }
      /**
       * Iterate through internal items. This method takes the same arguments that
       * `Array.prototype.forEach` takes.
       *
       * NOTE: The order of the mappings is NOT guaranteed.
       */
      unsortedForEach(aCallback, aThisArg) {
        this._array.forEach(aCallback, aThisArg);
      }
      /**
       * Add the given source mapping.
       *
       * @param Object aMapping
       */
      add(aMapping) {
        if (generatedPositionAfter(this._last, aMapping)) {
          this._last = aMapping;
          this._array.push(aMapping);
        } else {
          this._sorted = false;
          this._array.push(aMapping);
        }
      }
      /**
       * Returns the flat, sorted array of mappings. The mappings are sorted by
       * generated position.
       *
       * WARNING: This method returns internal data without copying, for
       * performance. The return value must NOT be mutated, and should be treated as
       * an immutable borrow. If you want to take ownership, you must make your own
       * copy.
       */
      toArray() {
        if (!this._sorted) {
          this._array.sort(util.compareByGeneratedPositionsInflated);
          this._sorted = true;
        }
        return this._array;
      }
    };
    exports2.MappingList = MappingList;
  }
});

// node_modules/source-map/lib/source-map-generator.js
var require_source_map_generator = __commonJS({
  "node_modules/source-map/lib/source-map-generator.js"(exports2) {
    var base64VLQ = require_base64_vlq();
    var util = require_util();
    var ArraySet = require_array_set().ArraySet;
    var MappingList = require_mapping_list().MappingList;
    var SourceMapGenerator = class _SourceMapGenerator {
      constructor(aArgs) {
        if (!aArgs) {
          aArgs = {};
        }
        this._file = util.getArg(aArgs, "file", null);
        this._sourceRoot = util.getArg(aArgs, "sourceRoot", null);
        this._skipValidation = util.getArg(aArgs, "skipValidation", false);
        this._sources = new ArraySet();
        this._names = new ArraySet();
        this._mappings = new MappingList();
        this._sourcesContents = null;
      }
      /**
       * Creates a new SourceMapGenerator based on a SourceMapConsumer
       *
       * @param aSourceMapConsumer The SourceMap.
       */
      static fromSourceMap(aSourceMapConsumer) {
        const sourceRoot = aSourceMapConsumer.sourceRoot;
        const generator = new _SourceMapGenerator({
          file: aSourceMapConsumer.file,
          sourceRoot
        });
        aSourceMapConsumer.eachMapping(function(mapping) {
          const newMapping = {
            generated: {
              line: mapping.generatedLine,
              column: mapping.generatedColumn
            }
          };
          if (mapping.source != null) {
            newMapping.source = mapping.source;
            if (sourceRoot != null) {
              newMapping.source = util.relative(sourceRoot, newMapping.source);
            }
            newMapping.original = {
              line: mapping.originalLine,
              column: mapping.originalColumn
            };
            if (mapping.name != null) {
              newMapping.name = mapping.name;
            }
          }
          generator.addMapping(newMapping);
        });
        aSourceMapConsumer.sources.forEach(function(sourceFile) {
          let sourceRelative = sourceFile;
          if (sourceRoot != null) {
            sourceRelative = util.relative(sourceRoot, sourceFile);
          }
          if (!generator._sources.has(sourceRelative)) {
            generator._sources.add(sourceRelative);
          }
          const content = aSourceMapConsumer.sourceContentFor(sourceFile);
          if (content != null) {
            generator.setSourceContent(sourceFile, content);
          }
        });
        return generator;
      }
      /**
       * Add a single mapping from original source line and column to the generated
       * source's line and column for this source map being created. The mapping
       * object should have the following properties:
       *
       *   - generated: An object with the generated line and column positions.
       *   - original: An object with the original line and column positions.
       *   - source: The original source file (relative to the sourceRoot).
       *   - name: An optional original token name for this mapping.
       */
      addMapping(aArgs) {
        const generated = util.getArg(aArgs, "generated");
        const original = util.getArg(aArgs, "original", null);
        let source = util.getArg(aArgs, "source", null);
        let name = util.getArg(aArgs, "name", null);
        if (!this._skipValidation) {
          this._validateMapping(generated, original, source, name);
        }
        if (source != null) {
          source = String(source);
          if (!this._sources.has(source)) {
            this._sources.add(source);
          }
        }
        if (name != null) {
          name = String(name);
          if (!this._names.has(name)) {
            this._names.add(name);
          }
        }
        this._mappings.add({
          generatedLine: generated.line,
          generatedColumn: generated.column,
          originalLine: original && original.line,
          originalColumn: original && original.column,
          source,
          name
        });
      }
      /**
       * Set the source content for a source file.
       */
      setSourceContent(aSourceFile, aSourceContent) {
        let source = aSourceFile;
        if (this._sourceRoot != null) {
          source = util.relative(this._sourceRoot, source);
        }
        if (aSourceContent != null) {
          if (!this._sourcesContents) {
            this._sourcesContents = /* @__PURE__ */ Object.create(null);
          }
          this._sourcesContents[util.toSetString(source)] = aSourceContent;
        } else if (this._sourcesContents) {
          delete this._sourcesContents[util.toSetString(source)];
          if (Object.keys(this._sourcesContents).length === 0) {
            this._sourcesContents = null;
          }
        }
      }
      /**
       * Applies the mappings of a sub-source-map for a specific source file to the
       * source map being generated. Each mapping to the supplied source file is
       * rewritten using the supplied source map. Note: The resolution for the
       * resulting mappings is the minimium of this map and the supplied map.
       *
       * @param aSourceMapConsumer The source map to be applied.
       * @param aSourceFile Optional. The filename of the source file.
       *        If omitted, SourceMapConsumer's file property will be used.
       * @param aSourceMapPath Optional. The dirname of the path to the source map
       *        to be applied. If relative, it is relative to the SourceMapConsumer.
       *        This parameter is needed when the two source maps aren't in the same
       *        directory, and the source map to be applied contains relative source
       *        paths. If so, those relative source paths need to be rewritten
       *        relative to the SourceMapGenerator.
       */
      applySourceMap(aSourceMapConsumer, aSourceFile, aSourceMapPath) {
        let sourceFile = aSourceFile;
        if (aSourceFile == null) {
          if (aSourceMapConsumer.file == null) {
            throw new Error(
              `SourceMapGenerator.prototype.applySourceMap requires either an explicit source file, or the source map's "file" property. Both were omitted.`
            );
          }
          sourceFile = aSourceMapConsumer.file;
        }
        const sourceRoot = this._sourceRoot;
        if (sourceRoot != null) {
          sourceFile = util.relative(sourceRoot, sourceFile);
        }
        const newSources = this._mappings.toArray().length > 0 ? new ArraySet() : this._sources;
        const newNames = new ArraySet();
        this._mappings.unsortedForEach(function(mapping) {
          if (mapping.source === sourceFile && mapping.originalLine != null) {
            const original = aSourceMapConsumer.originalPositionFor({
              line: mapping.originalLine,
              column: mapping.originalColumn
            });
            if (original.source != null) {
              mapping.source = original.source;
              if (aSourceMapPath != null) {
                mapping.source = util.join(aSourceMapPath, mapping.source);
              }
              if (sourceRoot != null) {
                mapping.source = util.relative(sourceRoot, mapping.source);
              }
              mapping.originalLine = original.line;
              mapping.originalColumn = original.column;
              if (original.name != null) {
                mapping.name = original.name;
              }
            }
          }
          const source = mapping.source;
          if (source != null && !newSources.has(source)) {
            newSources.add(source);
          }
          const name = mapping.name;
          if (name != null && !newNames.has(name)) {
            newNames.add(name);
          }
        }, this);
        this._sources = newSources;
        this._names = newNames;
        aSourceMapConsumer.sources.forEach(function(srcFile) {
          const content = aSourceMapConsumer.sourceContentFor(srcFile);
          if (content != null) {
            if (aSourceMapPath != null) {
              srcFile = util.join(aSourceMapPath, srcFile);
            }
            if (sourceRoot != null) {
              srcFile = util.relative(sourceRoot, srcFile);
            }
            this.setSourceContent(srcFile, content);
          }
        }, this);
      }
      /**
       * A mapping can have one of the three levels of data:
       *
       *   1. Just the generated position.
       *   2. The Generated position, original position, and original source.
       *   3. Generated and original position, original source, as well as a name
       *      token.
       *
       * To maintain consistency, we validate that any new mapping being added falls
       * in to one of these categories.
       */
      _validateMapping(aGenerated, aOriginal, aSource, aName) {
        if (aOriginal && typeof aOriginal.line !== "number" && typeof aOriginal.column !== "number") {
          throw new Error(
            "original.line and original.column are not numbers -- you probably meant to omit the original mapping entirely and only map the generated position. If so, pass null for the original mapping instead of an object with empty or null values."
          );
        }
        if (aGenerated && "line" in aGenerated && "column" in aGenerated && aGenerated.line > 0 && aGenerated.column >= 0 && !aOriginal && !aSource && !aName) {
        } else if (aGenerated && "line" in aGenerated && "column" in aGenerated && aOriginal && "line" in aOriginal && "column" in aOriginal && aGenerated.line > 0 && aGenerated.column >= 0 && aOriginal.line > 0 && aOriginal.column >= 0 && aSource) {
        } else {
          throw new Error(
            "Invalid mapping: " + JSON.stringify({
              generated: aGenerated,
              source: aSource,
              original: aOriginal,
              name: aName
            })
          );
        }
      }
      /**
       * Serialize the accumulated mappings in to the stream of base 64 VLQs
       * specified by the source map format.
       */
      _serializeMappings() {
        let previousGeneratedColumn = 0;
        let previousGeneratedLine = 1;
        let previousOriginalColumn = 0;
        let previousOriginalLine = 0;
        let previousName = 0;
        let previousSource = 0;
        let result = "";
        let next;
        let mapping;
        let nameIdx;
        let sourceIdx;
        const mappings = this._mappings.toArray();
        for (let i = 0, len = mappings.length; i < len; i++) {
          mapping = mappings[i];
          next = "";
          if (mapping.generatedLine !== previousGeneratedLine) {
            previousGeneratedColumn = 0;
            while (mapping.generatedLine !== previousGeneratedLine) {
              next += ";";
              previousGeneratedLine++;
            }
          } else if (i > 0) {
            if (!util.compareByGeneratedPositionsInflated(mapping, mappings[i - 1])) {
              continue;
            }
            next += ",";
          }
          next += base64VLQ.encode(
            mapping.generatedColumn - previousGeneratedColumn
          );
          previousGeneratedColumn = mapping.generatedColumn;
          if (mapping.source != null) {
            sourceIdx = this._sources.indexOf(mapping.source);
            next += base64VLQ.encode(sourceIdx - previousSource);
            previousSource = sourceIdx;
            next += base64VLQ.encode(
              mapping.originalLine - 1 - previousOriginalLine
            );
            previousOriginalLine = mapping.originalLine - 1;
            next += base64VLQ.encode(
              mapping.originalColumn - previousOriginalColumn
            );
            previousOriginalColumn = mapping.originalColumn;
            if (mapping.name != null) {
              nameIdx = this._names.indexOf(mapping.name);
              next += base64VLQ.encode(nameIdx - previousName);
              previousName = nameIdx;
            }
          }
          result += next;
        }
        return result;
      }
      _generateSourcesContent(aSources, aSourceRoot) {
        return aSources.map(function(source) {
          if (!this._sourcesContents) {
            return null;
          }
          if (aSourceRoot != null) {
            source = util.relative(aSourceRoot, source);
          }
          const key = util.toSetString(source);
          return Object.prototype.hasOwnProperty.call(this._sourcesContents, key) ? this._sourcesContents[key] : null;
        }, this);
      }
      /**
       * Externalize the source map.
       */
      toJSON() {
        const map = {
          version: this._version,
          sources: this._sources.toArray(),
          names: this._names.toArray(),
          mappings: this._serializeMappings()
        };
        if (this._file != null) {
          map.file = this._file;
        }
        if (this._sourceRoot != null) {
          map.sourceRoot = this._sourceRoot;
        }
        if (this._sourcesContents) {
          map.sourcesContent = this._generateSourcesContent(
            map.sources,
            map.sourceRoot
          );
        }
        return map;
      }
      /**
       * Render the source map being generated to a string.
       */
      toString() {
        return JSON.stringify(this.toJSON());
      }
    };
    SourceMapGenerator.prototype._version = 3;
    exports2.SourceMapGenerator = SourceMapGenerator;
  }
});

// node_modules/source-map/lib/binary-search.js
var require_binary_search = __commonJS({
  "node_modules/source-map/lib/binary-search.js"(exports2) {
    exports2.GREATEST_LOWER_BOUND = 1;
    exports2.LEAST_UPPER_BOUND = 2;
    function recursiveSearch(aLow, aHigh, aNeedle, aHaystack, aCompare, aBias) {
      const mid = Math.floor((aHigh - aLow) / 2) + aLow;
      const cmp = aCompare(aNeedle, aHaystack[mid], true);
      if (cmp === 0) {
        return mid;
      } else if (cmp > 0) {
        if (aHigh - mid > 1) {
          return recursiveSearch(mid, aHigh, aNeedle, aHaystack, aCompare, aBias);
        }
        if (aBias === exports2.LEAST_UPPER_BOUND) {
          return aHigh < aHaystack.length ? aHigh : -1;
        }
        return mid;
      }
      if (mid - aLow > 1) {
        return recursiveSearch(aLow, mid, aNeedle, aHaystack, aCompare, aBias);
      }
      if (aBias == exports2.LEAST_UPPER_BOUND) {
        return mid;
      }
      return aLow < 0 ? -1 : aLow;
    }
    exports2.search = function search(aNeedle, aHaystack, aCompare, aBias) {
      if (aHaystack.length === 0) {
        return -1;
      }
      let index = recursiveSearch(
        -1,
        aHaystack.length,
        aNeedle,
        aHaystack,
        aCompare,
        aBias || exports2.GREATEST_LOWER_BOUND
      );
      if (index < 0) {
        return -1;
      }
      while (index - 1 >= 0) {
        if (aCompare(aHaystack[index], aHaystack[index - 1], true) !== 0) {
          break;
        }
        --index;
      }
      return index;
    };
  }
});

// node_modules/source-map/lib/read-wasm.js
var require_read_wasm = __commonJS({
  "node_modules/source-map/lib/read-wasm.js"(exports2, module2) {
    "use strict";
    var fs = require("fs");
    var path = require("path");
    module2.exports = function readWasm() {
      return new Promise((resolve, reject) => {
        const wasmPath = path.join(__dirname, "mappings.wasm");
        fs.readFile(wasmPath, null, (error, data) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(data.buffer);
        });
      });
    };
    module2.exports.initialize = (_) => {
      console.debug(
        "SourceMapConsumer.initialize is a no-op when running in node.js"
      );
    };
  }
});

// node_modules/source-map/lib/wasm.js
var require_wasm = __commonJS({
  "node_modules/source-map/lib/wasm.js"(exports2, module2) {
    var readWasm = require_read_wasm();
    function Mapping() {
      this.generatedLine = 0;
      this.generatedColumn = 0;
      this.lastGeneratedColumn = null;
      this.source = null;
      this.originalLine = null;
      this.originalColumn = null;
      this.name = null;
    }
    var cachedWasm = null;
    module2.exports = function wasm() {
      if (cachedWasm) {
        return cachedWasm;
      }
      const callbackStack = [];
      cachedWasm = readWasm().then((buffer) => {
        return WebAssembly.instantiate(buffer, {
          env: {
            mapping_callback(generatedLine, generatedColumn, hasLastGeneratedColumn, lastGeneratedColumn, hasOriginal, source, originalLine, originalColumn, hasName, name) {
              const mapping = new Mapping();
              mapping.generatedLine = generatedLine + 1;
              mapping.generatedColumn = generatedColumn;
              if (hasLastGeneratedColumn) {
                mapping.lastGeneratedColumn = lastGeneratedColumn - 1;
              }
              if (hasOriginal) {
                mapping.source = source;
                mapping.originalLine = originalLine + 1;
                mapping.originalColumn = originalColumn;
                if (hasName) {
                  mapping.name = name;
                }
              }
              callbackStack[callbackStack.length - 1](mapping);
            },
            start_all_generated_locations_for() {
              console.time("all_generated_locations_for");
            },
            end_all_generated_locations_for() {
              console.timeEnd("all_generated_locations_for");
            },
            start_compute_column_spans() {
              console.time("compute_column_spans");
            },
            end_compute_column_spans() {
              console.timeEnd("compute_column_spans");
            },
            start_generated_location_for() {
              console.time("generated_location_for");
            },
            end_generated_location_for() {
              console.timeEnd("generated_location_for");
            },
            start_original_location_for() {
              console.time("original_location_for");
            },
            end_original_location_for() {
              console.timeEnd("original_location_for");
            },
            start_parse_mappings() {
              console.time("parse_mappings");
            },
            end_parse_mappings() {
              console.timeEnd("parse_mappings");
            },
            start_sort_by_generated_location() {
              console.time("sort_by_generated_location");
            },
            end_sort_by_generated_location() {
              console.timeEnd("sort_by_generated_location");
            },
            start_sort_by_original_location() {
              console.time("sort_by_original_location");
            },
            end_sort_by_original_location() {
              console.timeEnd("sort_by_original_location");
            }
          }
        });
      }).then((Wasm) => {
        return {
          exports: Wasm.instance.exports,
          withMappingCallback: (mappingCallback, f) => {
            callbackStack.push(mappingCallback);
            try {
              f();
            } finally {
              callbackStack.pop();
            }
          }
        };
      }).then(null, (e) => {
        cachedWasm = null;
        throw e;
      });
      return cachedWasm;
    };
  }
});

// node_modules/source-map/lib/source-map-consumer.js
var require_source_map_consumer = __commonJS({
  "node_modules/source-map/lib/source-map-consumer.js"(exports2) {
    var util = require_util();
    var binarySearch = require_binary_search();
    var ArraySet = require_array_set().ArraySet;
    var base64VLQ = require_base64_vlq();
    var readWasm = require_read_wasm();
    var wasm = require_wasm();
    var INTERNAL = /* @__PURE__ */ Symbol("smcInternal");
    var SourceMapConsumer = class _SourceMapConsumer {
      constructor(aSourceMap, aSourceMapURL) {
        if (aSourceMap == INTERNAL) {
          return Promise.resolve(this);
        }
        return _factory(aSourceMap, aSourceMapURL);
      }
      static initialize(opts) {
        readWasm.initialize(opts["lib/mappings.wasm"]);
      }
      static fromSourceMap(aSourceMap, aSourceMapURL) {
        return _factoryBSM(aSourceMap, aSourceMapURL);
      }
      /**
       * Construct a new `SourceMapConsumer` from `rawSourceMap` and `sourceMapUrl`
       * (see the `SourceMapConsumer` constructor for details. Then, invoke the `async
       * function f(SourceMapConsumer) -> T` with the newly constructed consumer, wait
       * for `f` to complete, call `destroy` on the consumer, and return `f`'s return
       * value.
       *
       * You must not use the consumer after `f` completes!
       *
       * By using `with`, you do not have to remember to manually call `destroy` on
       * the consumer, since it will be called automatically once `f` completes.
       *
       * ```js
       * const xSquared = await SourceMapConsumer.with(
       *   myRawSourceMap,
       *   null,
       *   async function (consumer) {
       *     // Use `consumer` inside here and don't worry about remembering
       *     // to call `destroy`.
       *
       *     const x = await whatever(consumer);
       *     return x * x;
       *   }
       * );
       *
       * // You may not use that `consumer` anymore out here; it has
       * // been destroyed. But you can use `xSquared`.
       * console.log(xSquared);
       * ```
       */
      static async with(rawSourceMap, sourceMapUrl, f) {
        const consumer = await new _SourceMapConsumer(rawSourceMap, sourceMapUrl);
        try {
          return await f(consumer);
        } finally {
          consumer.destroy();
        }
      }
      /**
       * Iterate over each mapping between an original source/line/column and a
       * generated line/column in this source map.
       *
       * @param Function aCallback
       *        The function that is called with each mapping.
       * @param Object aContext
       *        Optional. If specified, this object will be the value of `this` every
       *        time that `aCallback` is called.
       * @param aOrder
       *        Either `SourceMapConsumer.GENERATED_ORDER` or
       *        `SourceMapConsumer.ORIGINAL_ORDER`. Specifies whether you want to
       *        iterate over the mappings sorted by the generated file's line/column
       *        order or the original's source/line/column order, respectively. Defaults to
       *        `SourceMapConsumer.GENERATED_ORDER`.
       */
      eachMapping(aCallback, aContext, aOrder) {
        throw new Error("Subclasses must implement eachMapping");
      }
      /**
       * Returns all generated line and column information for the original source,
       * line, and column provided. If no column is provided, returns all mappings
       * corresponding to a either the line we are searching for or the next
       * closest line that has any mappings. Otherwise, returns all mappings
       * corresponding to the given line and either the column we are searching for
       * or the next closest column that has any offsets.
       *
       * The only argument is an object with the following properties:
       *
       *   - source: The filename of the original source.
       *   - line: The line number in the original source.  The line number is 1-based.
       *   - column: Optional. the column number in the original source.
       *    The column number is 0-based.
       *
       * and an array of objects is returned, each with the following properties:
       *
       *   - line: The line number in the generated source, or null.  The
       *    line number is 1-based.
       *   - column: The column number in the generated source, or null.
       *    The column number is 0-based.
       */
      allGeneratedPositionsFor(aArgs) {
        throw new Error("Subclasses must implement allGeneratedPositionsFor");
      }
      destroy() {
        throw new Error("Subclasses must implement destroy");
      }
    };
    SourceMapConsumer.prototype._version = 3;
    SourceMapConsumer.GENERATED_ORDER = 1;
    SourceMapConsumer.ORIGINAL_ORDER = 2;
    SourceMapConsumer.GREATEST_LOWER_BOUND = 1;
    SourceMapConsumer.LEAST_UPPER_BOUND = 2;
    exports2.SourceMapConsumer = SourceMapConsumer;
    var BasicSourceMapConsumer = class _BasicSourceMapConsumer extends SourceMapConsumer {
      constructor(aSourceMap, aSourceMapURL) {
        return super(INTERNAL).then((that) => {
          let sourceMap = aSourceMap;
          if (typeof aSourceMap === "string") {
            sourceMap = util.parseSourceMapInput(aSourceMap);
          }
          const version = util.getArg(sourceMap, "version");
          const sources = util.getArg(sourceMap, "sources").map(String);
          const names = util.getArg(sourceMap, "names", []);
          const sourceRoot = util.getArg(sourceMap, "sourceRoot", null);
          const sourcesContent = util.getArg(sourceMap, "sourcesContent", null);
          const mappings = util.getArg(sourceMap, "mappings");
          const file = util.getArg(sourceMap, "file", null);
          const x_google_ignoreList = util.getArg(
            sourceMap,
            "x_google_ignoreList",
            null
          );
          if (version != that._version) {
            throw new Error("Unsupported version: " + version);
          }
          that._sourceLookupCache = /* @__PURE__ */ new Map();
          that._names = ArraySet.fromArray(names.map(String), true);
          that._sources = ArraySet.fromArray(sources, true);
          that._absoluteSources = ArraySet.fromArray(
            that._sources.toArray().map(function(s) {
              return util.computeSourceURL(sourceRoot, s, aSourceMapURL);
            }),
            true
          );
          that.sourceRoot = sourceRoot;
          that.sourcesContent = sourcesContent;
          that._mappings = mappings;
          that._sourceMapURL = aSourceMapURL;
          that.file = file;
          that.x_google_ignoreList = x_google_ignoreList;
          that._computedColumnSpans = false;
          that._mappingsPtr = 0;
          that._wasm = null;
          return wasm().then((w) => {
            that._wasm = w;
            return that;
          });
        });
      }
      /**
       * Utility function to find the index of a source.  Returns -1 if not
       * found.
       */
      _findSourceIndex(aSource) {
        const cachedIndex = this._sourceLookupCache.get(aSource);
        if (typeof cachedIndex === "number") {
          return cachedIndex;
        }
        const sourceAsMapRelative = util.computeSourceURL(
          null,
          aSource,
          this._sourceMapURL
        );
        if (this._absoluteSources.has(sourceAsMapRelative)) {
          const index = this._absoluteSources.indexOf(sourceAsMapRelative);
          this._sourceLookupCache.set(aSource, index);
          return index;
        }
        const sourceAsSourceRootRelative = util.computeSourceURL(
          this.sourceRoot,
          aSource,
          this._sourceMapURL
        );
        if (this._absoluteSources.has(sourceAsSourceRootRelative)) {
          const index = this._absoluteSources.indexOf(sourceAsSourceRootRelative);
          this._sourceLookupCache.set(aSource, index);
          return index;
        }
        return -1;
      }
      /**
       * Create a BasicSourceMapConsumer from a SourceMapGenerator.
       *
       * @param SourceMapGenerator aSourceMap
       *        The source map that will be consumed.
       * @param String aSourceMapURL
       *        The URL at which the source map can be found (optional)
       * @returns BasicSourceMapConsumer
       */
      static fromSourceMap(aSourceMap, aSourceMapURL) {
        return new _BasicSourceMapConsumer(aSourceMap.toString());
      }
      get sources() {
        return this._absoluteSources.toArray();
      }
      _getMappingsPtr() {
        if (this._mappingsPtr === 0) {
          this._parseMappings();
        }
        return this._mappingsPtr;
      }
      /**
       * Parse the mappings in a string in to a data structure which we can easily
       * query (the ordered arrays in the `this.__generatedMappings` and
       * `this.__originalMappings` properties).
       */
      _parseMappings() {
        const aStr = this._mappings;
        const size = aStr.length;
        const mappingsBufPtr = this._wasm.exports.allocate_mappings(size) >>> 0;
        const mappingsBuf = new Uint8Array(
          this._wasm.exports.memory.buffer,
          mappingsBufPtr,
          size
        );
        for (let i = 0; i < size; i++) {
          mappingsBuf[i] = aStr.charCodeAt(i);
        }
        const mappingsPtr = this._wasm.exports.parse_mappings(mappingsBufPtr);
        if (!mappingsPtr) {
          const error = this._wasm.exports.get_last_error();
          let msg = `Error parsing mappings (code ${error}): `;
          switch (error) {
            case 1:
              msg += "the mappings contained a negative line, column, source index, or name index";
              break;
            case 2:
              msg += "the mappings contained a number larger than 2**32";
              break;
            case 3:
              msg += "reached EOF while in the middle of parsing a VLQ";
              break;
            case 4:
              msg += "invalid base 64 character while parsing a VLQ";
              break;
            default:
              msg += "unknown error code";
              break;
          }
          throw new Error(msg);
        }
        this._mappingsPtr = mappingsPtr;
      }
      eachMapping(aCallback, aContext, aOrder) {
        const context = aContext || null;
        const order = aOrder || SourceMapConsumer.GENERATED_ORDER;
        this._wasm.withMappingCallback(
          (mapping) => {
            if (mapping.source !== null) {
              mapping.source = this._absoluteSources.at(mapping.source);
              if (mapping.name !== null) {
                mapping.name = this._names.at(mapping.name);
              }
            }
            if (this._computedColumnSpans && mapping.lastGeneratedColumn === null) {
              mapping.lastGeneratedColumn = Infinity;
            }
            aCallback.call(context, mapping);
          },
          () => {
            switch (order) {
              case SourceMapConsumer.GENERATED_ORDER:
                this._wasm.exports.by_generated_location(this._getMappingsPtr());
                break;
              case SourceMapConsumer.ORIGINAL_ORDER:
                this._wasm.exports.by_original_location(this._getMappingsPtr());
                break;
              default:
                throw new Error("Unknown order of iteration.");
            }
          }
        );
      }
      allGeneratedPositionsFor(aArgs) {
        let source = util.getArg(aArgs, "source");
        const originalLine = util.getArg(aArgs, "line");
        const originalColumn = aArgs.column || 0;
        source = this._findSourceIndex(source);
        if (source < 0) {
          return [];
        }
        if (originalLine < 1) {
          throw new Error("Line numbers must be >= 1");
        }
        if (originalColumn < 0) {
          throw new Error("Column numbers must be >= 0");
        }
        const mappings = [];
        this._wasm.withMappingCallback(
          (m) => {
            let lastColumn = m.lastGeneratedColumn;
            if (this._computedColumnSpans && lastColumn === null) {
              lastColumn = Infinity;
            }
            mappings.push({
              line: m.generatedLine,
              column: m.generatedColumn,
              lastColumn
            });
          },
          () => {
            this._wasm.exports.all_generated_locations_for(
              this._getMappingsPtr(),
              source,
              originalLine - 1,
              "column" in aArgs,
              originalColumn
            );
          }
        );
        return mappings;
      }
      destroy() {
        if (this._mappingsPtr !== 0) {
          this._wasm.exports.free_mappings(this._mappingsPtr);
          this._mappingsPtr = 0;
        }
      }
      /**
       * Compute the last column for each generated mapping. The last column is
       * inclusive.
       */
      computeColumnSpans() {
        if (this._computedColumnSpans) {
          return;
        }
        this._wasm.exports.compute_column_spans(this._getMappingsPtr());
        this._computedColumnSpans = true;
      }
      /**
       * Returns the original source, line, and column information for the generated
       * source's line and column positions provided. The only argument is an object
       * with the following properties:
       *
       *   - line: The line number in the generated source.  The line number
       *     is 1-based.
       *   - column: The column number in the generated source.  The column
       *     number is 0-based.
       *   - bias: Either 'SourceMapConsumer.GREATEST_LOWER_BOUND' or
       *     'SourceMapConsumer.LEAST_UPPER_BOUND'. Specifies whether to return the
       *     closest element that is smaller than or greater than the one we are
       *     searching for, respectively, if the exact element cannot be found.
       *     Defaults to 'SourceMapConsumer.GREATEST_LOWER_BOUND'.
       *
       * and an object is returned with the following properties:
       *
       *   - source: The original source file, or null.
       *   - line: The line number in the original source, or null.  The
       *     line number is 1-based.
       *   - column: The column number in the original source, or null.  The
       *     column number is 0-based.
       *   - name: The original identifier, or null.
       */
      originalPositionFor(aArgs) {
        const needle = {
          generatedLine: util.getArg(aArgs, "line"),
          generatedColumn: util.getArg(aArgs, "column")
        };
        if (needle.generatedLine < 1) {
          throw new Error("Line numbers must be >= 1");
        }
        if (needle.generatedColumn < 0) {
          throw new Error("Column numbers must be >= 0");
        }
        let bias = util.getArg(
          aArgs,
          "bias",
          SourceMapConsumer.GREATEST_LOWER_BOUND
        );
        if (bias == null) {
          bias = SourceMapConsumer.GREATEST_LOWER_BOUND;
        }
        let mapping;
        this._wasm.withMappingCallback(
          (m) => mapping = m,
          () => {
            this._wasm.exports.original_location_for(
              this._getMappingsPtr(),
              needle.generatedLine - 1,
              needle.generatedColumn,
              bias
            );
          }
        );
        if (mapping) {
          if (mapping.generatedLine === needle.generatedLine) {
            let source = util.getArg(mapping, "source", null);
            if (source !== null) {
              source = this._absoluteSources.at(source);
            }
            let name = util.getArg(mapping, "name", null);
            if (name !== null) {
              name = this._names.at(name);
            }
            return {
              source,
              line: util.getArg(mapping, "originalLine", null),
              column: util.getArg(mapping, "originalColumn", null),
              name
            };
          }
        }
        return {
          source: null,
          line: null,
          column: null,
          name: null
        };
      }
      /**
       * Return true if we have the source content for every source in the source
       * map, false otherwise.
       */
      hasContentsOfAllSources() {
        if (!this.sourcesContent) {
          return false;
        }
        return this.sourcesContent.length >= this._sources.size() && !this.sourcesContent.some(function(sc) {
          return sc == null;
        });
      }
      /**
       * Returns the original source content. The only argument is the url of the
       * original source file. Returns null if no original source content is
       * available.
       */
      sourceContentFor(aSource, nullOnMissing) {
        if (!this.sourcesContent) {
          return null;
        }
        const index = this._findSourceIndex(aSource);
        if (index >= 0) {
          return this.sourcesContent[index];
        }
        if (nullOnMissing) {
          return null;
        }
        throw new Error('"' + aSource + '" is not in the SourceMap.');
      }
      /**
       * Returns the generated line and column information for the original source,
       * line, and column positions provided. The only argument is an object with
       * the following properties:
       *
       *   - source: The filename of the original source.
       *   - line: The line number in the original source.  The line number
       *     is 1-based.
       *   - column: The column number in the original source.  The column
       *     number is 0-based.
       *   - bias: Either 'SourceMapConsumer.GREATEST_LOWER_BOUND' or
       *     'SourceMapConsumer.LEAST_UPPER_BOUND'. Specifies whether to return the
       *     closest element that is smaller than or greater than the one we are
       *     searching for, respectively, if the exact element cannot be found.
       *     Defaults to 'SourceMapConsumer.GREATEST_LOWER_BOUND'.
       *
       * and an object is returned with the following properties:
       *
       *   - line: The line number in the generated source, or null.  The
       *     line number is 1-based.
       *   - column: The column number in the generated source, or null.
       *     The column number is 0-based.
       */
      generatedPositionFor(aArgs) {
        let source = util.getArg(aArgs, "source");
        source = this._findSourceIndex(source);
        if (source < 0) {
          return {
            line: null,
            column: null,
            lastColumn: null
          };
        }
        const needle = {
          source,
          originalLine: util.getArg(aArgs, "line"),
          originalColumn: util.getArg(aArgs, "column")
        };
        if (needle.originalLine < 1) {
          throw new Error("Line numbers must be >= 1");
        }
        if (needle.originalColumn < 0) {
          throw new Error("Column numbers must be >= 0");
        }
        let bias = util.getArg(
          aArgs,
          "bias",
          SourceMapConsumer.GREATEST_LOWER_BOUND
        );
        if (bias == null) {
          bias = SourceMapConsumer.GREATEST_LOWER_BOUND;
        }
        let mapping;
        this._wasm.withMappingCallback(
          (m) => mapping = m,
          () => {
            this._wasm.exports.generated_location_for(
              this._getMappingsPtr(),
              needle.source,
              needle.originalLine - 1,
              needle.originalColumn,
              bias
            );
          }
        );
        if (mapping) {
          if (mapping.source === needle.source) {
            let lastColumn = mapping.lastGeneratedColumn;
            if (this._computedColumnSpans && lastColumn === null) {
              lastColumn = Infinity;
            }
            return {
              line: util.getArg(mapping, "generatedLine", null),
              column: util.getArg(mapping, "generatedColumn", null),
              lastColumn
            };
          }
        }
        return {
          line: null,
          column: null,
          lastColumn: null
        };
      }
    };
    BasicSourceMapConsumer.prototype.consumer = SourceMapConsumer;
    exports2.BasicSourceMapConsumer = BasicSourceMapConsumer;
    var IndexedSourceMapConsumer = class extends SourceMapConsumer {
      constructor(aSourceMap, aSourceMapURL) {
        return super(INTERNAL).then((that) => {
          let sourceMap = aSourceMap;
          if (typeof aSourceMap === "string") {
            sourceMap = util.parseSourceMapInput(aSourceMap);
          }
          const version = util.getArg(sourceMap, "version");
          const sections = util.getArg(sourceMap, "sections");
          if (version != that._version) {
            throw new Error("Unsupported version: " + version);
          }
          let lastOffset = {
            line: -1,
            column: 0
          };
          return Promise.all(
            sections.map((s) => {
              if (s.url) {
                throw new Error(
                  "Support for url field in sections not implemented."
                );
              }
              const offset = util.getArg(s, "offset");
              const offsetLine = util.getArg(offset, "line");
              const offsetColumn = util.getArg(offset, "column");
              if (offsetLine < lastOffset.line || offsetLine === lastOffset.line && offsetColumn < lastOffset.column) {
                throw new Error(
                  "Section offsets must be ordered and non-overlapping."
                );
              }
              lastOffset = offset;
              const cons = new SourceMapConsumer(
                util.getArg(s, "map"),
                aSourceMapURL
              );
              return cons.then((consumer) => {
                return {
                  generatedOffset: {
                    // The offset fields are 0-based, but we use 1-based indices when
                    // encoding/decoding from VLQ.
                    generatedLine: offsetLine + 1,
                    generatedColumn: offsetColumn + 1
                  },
                  consumer
                };
              });
            })
          ).then((s) => {
            that._sections = s;
            return that;
          });
        });
      }
      /**
       * The list of original sources.
       */
      get sources() {
        const sources = [];
        for (let i = 0; i < this._sections.length; i++) {
          for (let j = 0; j < this._sections[i].consumer.sources.length; j++) {
            sources.push(this._sections[i].consumer.sources[j]);
          }
        }
        return sources;
      }
      /**
       * Returns the original source, line, and column information for the generated
       * source's line and column positions provided. The only argument is an object
       * with the following properties:
       *
       *   - line: The line number in the generated source.  The line number
       *     is 1-based.
       *   - column: The column number in the generated source.  The column
       *     number is 0-based.
       *
       * and an object is returned with the following properties:
       *
       *   - source: The original source file, or null.
       *   - line: The line number in the original source, or null.  The
       *     line number is 1-based.
       *   - column: The column number in the original source, or null.  The
       *     column number is 0-based.
       *   - name: The original identifier, or null.
       */
      originalPositionFor(aArgs) {
        const needle = {
          generatedLine: util.getArg(aArgs, "line"),
          generatedColumn: util.getArg(aArgs, "column")
        };
        const sectionIndex = binarySearch.search(
          needle,
          this._sections,
          function(aNeedle, section2) {
            const cmp = aNeedle.generatedLine - section2.generatedOffset.generatedLine;
            if (cmp) {
              return cmp;
            }
            return aNeedle.generatedColumn - (section2.generatedOffset.generatedColumn - 1);
          }
        );
        const section = this._sections[sectionIndex];
        if (!section) {
          return {
            source: null,
            line: null,
            column: null,
            name: null
          };
        }
        return section.consumer.originalPositionFor({
          line: needle.generatedLine - (section.generatedOffset.generatedLine - 1),
          column: needle.generatedColumn - (section.generatedOffset.generatedLine === needle.generatedLine ? section.generatedOffset.generatedColumn - 1 : 0),
          bias: aArgs.bias
        });
      }
      /**
       * Return true if we have the source content for every source in the source
       * map, false otherwise.
       */
      hasContentsOfAllSources() {
        return this._sections.every(function(s) {
          return s.consumer.hasContentsOfAllSources();
        });
      }
      /**
       * Returns the original source content. The only argument is the url of the
       * original source file. Returns null if no original source content is
       * available.
       */
      sourceContentFor(aSource, nullOnMissing) {
        for (let i = 0; i < this._sections.length; i++) {
          const section = this._sections[i];
          const content = section.consumer.sourceContentFor(aSource, true);
          if (content) {
            return content;
          }
        }
        if (nullOnMissing) {
          return null;
        }
        throw new Error('"' + aSource + '" is not in the SourceMap.');
      }
      _findSectionIndex(source) {
        for (let i = 0; i < this._sections.length; i++) {
          const { consumer } = this._sections[i];
          if (consumer._findSourceIndex(source) !== -1) {
            return i;
          }
        }
        return -1;
      }
      /**
       * Returns the generated line and column information for the original source,
       * line, and column positions provided. The only argument is an object with
       * the following properties:
       *
       *   - source: The filename of the original source.
       *   - line: The line number in the original source.  The line number
       *     is 1-based.
       *   - column: The column number in the original source.  The column
       *     number is 0-based.
       *
       * and an object is returned with the following properties:
       *
       *   - line: The line number in the generated source, or null.  The
       *     line number is 1-based.
       *   - column: The column number in the generated source, or null.
       *     The column number is 0-based.
       */
      generatedPositionFor(aArgs) {
        const index = this._findSectionIndex(util.getArg(aArgs, "source"));
        const section = index >= 0 ? this._sections[index] : null;
        const nextSection = index >= 0 && index + 1 < this._sections.length ? this._sections[index + 1] : null;
        const generatedPosition = section && section.consumer.generatedPositionFor(aArgs);
        if (generatedPosition && generatedPosition.line !== null) {
          const lineShift = section.generatedOffset.generatedLine - 1;
          const columnShift = section.generatedOffset.generatedColumn - 1;
          if (generatedPosition.line === 1) {
            generatedPosition.column += columnShift;
            if (typeof generatedPosition.lastColumn === "number") {
              generatedPosition.lastColumn += columnShift;
            }
          }
          if (generatedPosition.lastColumn === Infinity && nextSection && generatedPosition.line === nextSection.generatedOffset.generatedLine) {
            generatedPosition.lastColumn = nextSection.generatedOffset.generatedColumn - 2;
          }
          generatedPosition.line += lineShift;
          return generatedPosition;
        }
        return {
          line: null,
          column: null,
          lastColumn: null
        };
      }
      allGeneratedPositionsFor(aArgs) {
        const index = this._findSectionIndex(util.getArg(aArgs, "source"));
        const section = index >= 0 ? this._sections[index] : null;
        const nextSection = index >= 0 && index + 1 < this._sections.length ? this._sections[index + 1] : null;
        if (!section) return [];
        return section.consumer.allGeneratedPositionsFor(aArgs).map((generatedPosition) => {
          const lineShift = section.generatedOffset.generatedLine - 1;
          const columnShift = section.generatedOffset.generatedColumn - 1;
          if (generatedPosition.line === 1) {
            generatedPosition.column += columnShift;
            if (typeof generatedPosition.lastColumn === "number") {
              generatedPosition.lastColumn += columnShift;
            }
          }
          if (generatedPosition.lastColumn === Infinity && nextSection && generatedPosition.line === nextSection.generatedOffset.generatedLine) {
            generatedPosition.lastColumn = nextSection.generatedOffset.generatedColumn - 2;
          }
          generatedPosition.line += lineShift;
          return generatedPosition;
        });
      }
      eachMapping(aCallback, aContext, aOrder) {
        this._sections.forEach((section, index) => {
          const nextSection = index + 1 < this._sections.length ? this._sections[index + 1] : null;
          const { generatedOffset } = section;
          const lineShift = generatedOffset.generatedLine - 1;
          const columnShift = generatedOffset.generatedColumn - 1;
          section.consumer.eachMapping(
            function(mapping) {
              if (mapping.generatedLine === 1) {
                mapping.generatedColumn += columnShift;
                if (typeof mapping.lastGeneratedColumn === "number") {
                  mapping.lastGeneratedColumn += columnShift;
                }
              }
              if (mapping.lastGeneratedColumn === Infinity && nextSection && mapping.generatedLine === nextSection.generatedOffset.generatedLine) {
                mapping.lastGeneratedColumn = nextSection.generatedOffset.generatedColumn - 2;
              }
              mapping.generatedLine += lineShift;
              aCallback.call(this, mapping);
            },
            aContext,
            aOrder
          );
        });
      }
      computeColumnSpans() {
        for (let i = 0; i < this._sections.length; i++) {
          this._sections[i].consumer.computeColumnSpans();
        }
      }
      destroy() {
        for (let i = 0; i < this._sections.length; i++) {
          this._sections[i].consumer.destroy();
        }
      }
    };
    exports2.IndexedSourceMapConsumer = IndexedSourceMapConsumer;
    function _factory(aSourceMap, aSourceMapURL) {
      let sourceMap = aSourceMap;
      if (typeof aSourceMap === "string") {
        sourceMap = util.parseSourceMapInput(aSourceMap);
      }
      const consumer = sourceMap.sections != null ? new IndexedSourceMapConsumer(sourceMap, aSourceMapURL) : new BasicSourceMapConsumer(sourceMap, aSourceMapURL);
      return Promise.resolve(consumer);
    }
    function _factoryBSM(aSourceMap, aSourceMapURL) {
      return BasicSourceMapConsumer.fromSourceMap(aSourceMap, aSourceMapURL);
    }
  }
});

// node_modules/source-map/lib/source-node.js
var require_source_node = __commonJS({
  "node_modules/source-map/lib/source-node.js"(exports2) {
    var SourceMapGenerator = require_source_map_generator().SourceMapGenerator;
    var util = require_util();
    var REGEX_NEWLINE = /(\r?\n)/;
    var NEWLINE_CODE = 10;
    var isSourceNode = "$$$isSourceNode$$$";
    var SourceNode = class _SourceNode {
      constructor(aLine, aColumn, aSource, aChunks, aName) {
        this.children = [];
        this.sourceContents = /* @__PURE__ */ Object.create(null);
        this.line = aLine == null ? null : aLine;
        this.column = aColumn == null ? null : aColumn;
        this.source = aSource == null ? null : aSource;
        this.name = aName == null ? null : aName;
        this[isSourceNode] = true;
        if (aChunks != null) this.add(aChunks);
      }
      /**
       * Creates a SourceNode from generated code and a SourceMapConsumer.
       *
       * @param aGeneratedCode The generated code
       * @param aSourceMapConsumer The SourceMap for the generated code
       * @param aRelativePath Optional. The path that relative sources in the
       *        SourceMapConsumer should be relative to.
       */
      static fromStringWithSourceMap(aGeneratedCode, aSourceMapConsumer, aRelativePath) {
        const node = new _SourceNode();
        const remainingLines = aGeneratedCode.split(REGEX_NEWLINE);
        let remainingLinesIndex = 0;
        const shiftNextLine = function() {
          const lineContents = getNextLine();
          const newLine = getNextLine() || "";
          return lineContents + newLine;
          function getNextLine() {
            return remainingLinesIndex < remainingLines.length ? remainingLines[remainingLinesIndex++] : void 0;
          }
        };
        let lastGeneratedLine = 1, lastGeneratedColumn = 0;
        let lastMapping = null;
        let nextLine;
        aSourceMapConsumer.eachMapping(function(mapping) {
          if (lastMapping !== null) {
            if (lastGeneratedLine < mapping.generatedLine) {
              addMappingWithCode(lastMapping, shiftNextLine());
              lastGeneratedLine++;
              lastGeneratedColumn = 0;
            } else {
              nextLine = remainingLines[remainingLinesIndex] || "";
              const code = nextLine.substr(
                0,
                mapping.generatedColumn - lastGeneratedColumn
              );
              remainingLines[remainingLinesIndex] = nextLine.substr(
                mapping.generatedColumn - lastGeneratedColumn
              );
              lastGeneratedColumn = mapping.generatedColumn;
              addMappingWithCode(lastMapping, code);
              lastMapping = mapping;
              return;
            }
          }
          while (lastGeneratedLine < mapping.generatedLine) {
            node.add(shiftNextLine());
            lastGeneratedLine++;
          }
          if (lastGeneratedColumn < mapping.generatedColumn) {
            nextLine = remainingLines[remainingLinesIndex] || "";
            node.add(nextLine.substr(0, mapping.generatedColumn));
            remainingLines[remainingLinesIndex] = nextLine.substr(
              mapping.generatedColumn
            );
            lastGeneratedColumn = mapping.generatedColumn;
          }
          lastMapping = mapping;
        }, this);
        if (remainingLinesIndex < remainingLines.length) {
          if (lastMapping) {
            addMappingWithCode(lastMapping, shiftNextLine());
          }
          node.add(remainingLines.splice(remainingLinesIndex).join(""));
        }
        aSourceMapConsumer.sources.forEach(function(sourceFile) {
          const content = aSourceMapConsumer.sourceContentFor(sourceFile);
          if (content != null) {
            if (aRelativePath != null) {
              sourceFile = util.join(aRelativePath, sourceFile);
            }
            node.setSourceContent(sourceFile, content);
          }
        });
        return node;
        function addMappingWithCode(mapping, code) {
          if (mapping === null || mapping.source === void 0) {
            node.add(code);
          } else {
            const source = aRelativePath ? util.join(aRelativePath, mapping.source) : mapping.source;
            node.add(
              new _SourceNode(
                mapping.originalLine,
                mapping.originalColumn,
                source,
                code,
                mapping.name
              )
            );
          }
        }
      }
      /**
       * Add a chunk of generated JS to this source node.
       *
       * @param aChunk A string snippet of generated JS code, another instance of
       *        SourceNode, or an array where each member is one of those things.
       */
      add(aChunk) {
        if (Array.isArray(aChunk)) {
          aChunk.forEach(function(chunk) {
            this.add(chunk);
          }, this);
        } else if (aChunk[isSourceNode] || typeof aChunk === "string") {
          if (aChunk) {
            this.children.push(aChunk);
          }
        } else {
          throw new TypeError(
            "Expected a SourceNode, string, or an array of SourceNodes and strings. Got " + aChunk
          );
        }
        return this;
      }
      /**
       * Add a chunk of generated JS to the beginning of this source node.
       *
       * @param aChunk A string snippet of generated JS code, another instance of
       *        SourceNode, or an array where each member is one of those things.
       */
      prepend(aChunk) {
        if (Array.isArray(aChunk)) {
          for (let i = aChunk.length - 1; i >= 0; i--) {
            this.prepend(aChunk[i]);
          }
        } else if (aChunk[isSourceNode] || typeof aChunk === "string") {
          this.children.unshift(aChunk);
        } else {
          throw new TypeError(
            "Expected a SourceNode, string, or an array of SourceNodes and strings. Got " + aChunk
          );
        }
        return this;
      }
      /**
       * Walk over the tree of JS snippets in this node and its children. The
       * walking function is called once for each snippet of JS and is passed that
       * snippet and the its original associated source's line/column location.
       *
       * @param aFn The traversal function.
       */
      walk(aFn) {
        let chunk;
        for (let i = 0, len = this.children.length; i < len; i++) {
          chunk = this.children[i];
          if (chunk[isSourceNode]) {
            chunk.walk(aFn);
          } else if (chunk !== "") {
            aFn(chunk, {
              source: this.source,
              line: this.line,
              column: this.column,
              name: this.name
            });
          }
        }
      }
      /**
       * Like `String.prototype.join` except for SourceNodes. Inserts `aStr` between
       * each of `this.children`.
       *
       * @param aSep The separator.
       */
      join(aSep) {
        let newChildren;
        let i;
        const len = this.children.length;
        if (len > 0) {
          newChildren = [];
          for (i = 0; i < len - 1; i++) {
            newChildren.push(this.children[i]);
            newChildren.push(aSep);
          }
          newChildren.push(this.children[i]);
          this.children = newChildren;
        }
        return this;
      }
      /**
       * Call String.prototype.replace on the very right-most source snippet. Useful
       * for trimming whitespace from the end of a source node, etc.
       *
       * @param aPattern The pattern to replace.
       * @param aReplacement The thing to replace the pattern with.
       */
      replaceRight(aPattern, aReplacement) {
        const lastChild = this.children[this.children.length - 1];
        if (lastChild[isSourceNode]) {
          lastChild.replaceRight(aPattern, aReplacement);
        } else if (typeof lastChild === "string") {
          this.children[this.children.length - 1] = lastChild.replace(
            aPattern,
            aReplacement
          );
        } else {
          this.children.push("".replace(aPattern, aReplacement));
        }
        return this;
      }
      /**
       * Set the source content for a source file. This will be added to the SourceMapGenerator
       * in the sourcesContent field.
       *
       * @param aSourceFile The filename of the source file
       * @param aSourceContent The content of the source file
       */
      setSourceContent(aSourceFile, aSourceContent) {
        this.sourceContents[util.toSetString(aSourceFile)] = aSourceContent;
      }
      /**
       * Walk over the tree of SourceNodes. The walking function is called for each
       * source file content and is passed the filename and source content.
       *
       * @param aFn The traversal function.
       */
      walkSourceContents(aFn) {
        for (let i = 0, len = this.children.length; i < len; i++) {
          if (this.children[i][isSourceNode]) {
            this.children[i].walkSourceContents(aFn);
          }
        }
        const sources = Object.keys(this.sourceContents);
        for (let i = 0, len = sources.length; i < len; i++) {
          aFn(util.fromSetString(sources[i]), this.sourceContents[sources[i]]);
        }
      }
      /**
       * Return the string representation of this source node. Walks over the tree
       * and concatenates all the various snippets together to one string.
       */
      toString() {
        let str = "";
        this.walk(function(chunk) {
          str += chunk;
        });
        return str;
      }
      /**
       * Returns the string representation of this source node along with a source
       * map.
       */
      toStringWithSourceMap(aArgs) {
        const generated = {
          code: "",
          line: 1,
          column: 0
        };
        const map = new SourceMapGenerator(aArgs);
        let sourceMappingActive = false;
        let lastOriginalSource = null;
        let lastOriginalLine = null;
        let lastOriginalColumn = null;
        let lastOriginalName = null;
        this.walk(function(chunk, original) {
          generated.code += chunk;
          if (original.source !== null && original.line !== null && original.column !== null) {
            if (lastOriginalSource !== original.source || lastOriginalLine !== original.line || lastOriginalColumn !== original.column || lastOriginalName !== original.name) {
              map.addMapping({
                source: original.source,
                original: {
                  line: original.line,
                  column: original.column
                },
                generated: {
                  line: generated.line,
                  column: generated.column
                },
                name: original.name
              });
            }
            lastOriginalSource = original.source;
            lastOriginalLine = original.line;
            lastOriginalColumn = original.column;
            lastOriginalName = original.name;
            sourceMappingActive = true;
          } else if (sourceMappingActive) {
            map.addMapping({
              generated: {
                line: generated.line,
                column: generated.column
              }
            });
            lastOriginalSource = null;
            sourceMappingActive = false;
          }
          for (let idx = 0, length = chunk.length; idx < length; idx++) {
            if (chunk.charCodeAt(idx) === NEWLINE_CODE) {
              generated.line++;
              generated.column = 0;
              if (idx + 1 === length) {
                lastOriginalSource = null;
                sourceMappingActive = false;
              } else if (sourceMappingActive) {
                map.addMapping({
                  source: original.source,
                  original: {
                    line: original.line,
                    column: original.column
                  },
                  generated: {
                    line: generated.line,
                    column: generated.column
                  },
                  name: original.name
                });
              }
            } else {
              generated.column++;
            }
          }
        });
        this.walkSourceContents(function(sourceFile, sourceContent) {
          map.setSourceContent(sourceFile, sourceContent);
        });
        return { code: generated.code, map };
      }
    };
    exports2.SourceNode = SourceNode;
  }
});

// node_modules/source-map/source-map.js
var require_source_map = __commonJS({
  "node_modules/source-map/source-map.js"(exports2) {
    exports2.SourceMapGenerator = require_source_map_generator().SourceMapGenerator;
    exports2.SourceMapConsumer = require_source_map_consumer().SourceMapConsumer;
    exports2.SourceNode = require_source_node().SourceNode;
  }
});

// lib/sourcemap.js
var require_sourcemap = __commonJS({
  "lib/sourcemap.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { SourceMapConsumer } = require_source_map();
    var { parseStackText } = require_tracer();
    function basename(u) {
      if (!u) return "";
      const s = String(u).split("?")[0].split("#")[0];
      const i = s.lastIndexOf("/");
      return i >= 0 ? s.slice(i + 1) : s;
    }
    function parseInlineMap(sourceMapURL) {
      if (!sourceMapURL || typeof sourceMapURL !== "string") return null;
      const m = /base64,([A-Za-z0-9+/=]+)\s*$/.exec(sourceMapURL);
      if (!m) return null;
      try {
        return JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
      } catch (e) {
        return null;
      }
    }
    var SourceResolver = class {
      constructor(client, opts = {}) {
        this.client = client;
        this.projectRoot = opts.projectRoot || process.env.MINIGAME_PROJECT_ROOT || null;
        this.scripts = /* @__PURE__ */ new Map();
        this._byUrl = /* @__PURE__ */ new Map();
        this._sources = /* @__PURE__ */ new Map();
        this._consumers = /* @__PURE__ */ new Map();
        this._contentCache = /* @__PURE__ */ new Map();
        this._lineStarts = /* @__PURE__ */ new Map();
        this._off = null;
        this.started = false;
      }
      async start() {
        if (this.started) return this;
        this.started = true;
        this._off = this.client.on("Debugger.scriptParsed", (p) => this._onScriptParsed(p));
        try {
          await this.client.send("Debugger.enable");
        } catch (e) {
        }
        return this;
      }
      _onScriptParsed(p) {
        if (!p || !p.scriptId) return;
        const meta = {
          scriptId: p.scriptId,
          url: p.url || "",
          sourceMapURL: p.sourceMapURL || "",
          startLine: p.startLine || 0,
          endLine: p.endLine || 0,
          hash: p.hash || ""
        };
        this.scripts.set(p.scriptId, meta);
        if (meta.url) this._byUrl.set(meta.url, p.scriptId);
      }
      _findScript(url) {
        if (!url) return null;
        const direct = this._byUrl.get(url);
        if (direct) return this.scripts.get(direct);
        const name = basename(url);
        for (const s of this.scripts.values()) {
          if (s.url && basename(s.url) === name) return s;
        }
        return null;
      }
      async getScriptSource(script) {
        if (!script) return null;
        if (this._sources.has(script.scriptId)) return this._sources.get(script.scriptId);
        let src = null;
        try {
          const r = await this.client.send("Debugger.getScriptSource", { scriptId: script.scriptId }, 8e3);
          src = r && r.scriptSource ? r.scriptSource : null;
        } catch (e) {
          src = null;
        }
        this._sources.set(script.scriptId, src);
        return src;
      }
      async _consumerFor(script) {
        if (!script) return null;
        if (this._consumers.has(script.scriptId)) return this._consumers.get(script.scriptId);
        const p = (async () => {
          const raw = parseInlineMap(script.sourceMapURL);
          if (!raw) return null;
          try {
            const consumer = await new SourceMapConsumer(raw);
            return consumer;
          } catch (e) {
            return null;
          }
        })();
        this._consumers.set(script.scriptId, p);
        return p;
      }
      // 偏移量 -> 转译文件的 1-based 行列
      // 行首偏移量按脚本缓存（源码本身也缓存），多次查询时用二分查找，不再每次从头扫到偏移量
      async _lineStartOf(script) {
        if (this._lineStarts.has(script.scriptId)) return this._lineStarts.get(script.scriptId);
        let starts = null;
        const src = await this.getScriptSource(script);
        if (src) {
          starts = [0];
          for (let i = 0; i < src.length; i++) {
            if (src.charCodeAt(i) === 10) starts.push(i + 1);
          }
        }
        this._lineStarts.set(script.scriptId, starts);
        return starts;
      }
      async _lineColAt(script, offset) {
        const starts = await this._lineStartOf(script);
        if (!starts) return null;
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
          const mid = lo + hi + 1 >> 1;
          if (starts[mid] <= offset) lo = mid;
          else hi = mid - 1;
        }
        return { line: lo + 1, column: Math.max(0, offset - starts[lo]) };
      }
      // 偏移量 -> 原始文件位置（1-based 行列）
      async originalForOffset(script, offset) {
        if (!script) return null;
        const lc = await this._lineColAt(script, offset);
        if (!lc) return { file: script.url || "<unknown>", line: 0, column: 0, mapped: false };
        const consumer = await this._consumerFor(script);
        if (consumer) {
          let pos = consumer.originalPositionFor({ line: lc.line, column: lc.column });
          if (!pos || pos.line == null) pos = consumer.originalPositionFor({ line: lc.line, column: 0 });
          if (pos && pos.line != null) {
            return {
              file: pos.source || script.url || "<anonymous>",
              line: pos.line,
              column: pos.column == null ? 0 : pos.column,
              name: pos.name || null,
              scriptUrl: script.url,
              mapped: true
            };
          }
        }
        return { file: script.url || "<anonymous>", line: lc.line, column: lc.column, mapped: false, scriptUrl: script.url };
      }
      // 解析单个运行时帧；lineBase 表示输入行号是 0 基还是 1 基
      async resolveFrame(frame) {
        const url = frame.url || "";
        const line = Number(frame.line);
        const column = Number(frame.column || 0);
        const script = this._findScript(url);
        if (!script) {
          return {
            functionName: frame.functionName || "",
            file: url || "<anonymous>",
            line: Number.isFinite(line) ? line + (frame.lineBase === 1 ? 0 : 1) : 0,
            column,
            mapped: false,
            scriptUrl: url
          };
        }
        const consumer = await this._consumerFor(script);
        if (consumer) {
          for (const base of [frame.lineBase === 1 ? 1 : 0, 1, 0]) {
            const genLine = line + base;
            if (!Number.isFinite(genLine) || genLine <= 0) continue;
            let pos = consumer.originalPositionFor({ line: genLine, column });
            if (!pos || pos.line == null) pos = consumer.originalPositionFor({ line: genLine, column: 0 });
            if (pos && pos.line != null) {
              return {
                functionName: frame.functionName || "",
                file: pos.source || url,
                line: pos.line,
                column: pos.column == null ? 0 : pos.column,
                name: pos.name || null,
                mapped: true,
                scriptUrl: url
              };
            }
          }
        }
        return {
          functionName: frame.functionName || "",
          file: url,
          line: Number.isFinite(line) ? line + (frame.lineBase === 1 ? 0 : 1) : 0,
          column,
          mapped: false,
          scriptUrl: url
        };
      }
      async resolveStack(stackText, maxFrames = 8) {
        const frames = parseStackText(stackText).slice(0, maxFrames);
        const out = [];
        for (const f of frames) out.push(await this.resolveFrame(f));
        return out;
      }
      // 读取原始源码片段（优先内联 sourcesContent，其次 projectRoot 本地文件）
      async snippet(location, span = 2) {
        if (!location || !location.file) return null;
        const key = `${location.file}`;
        let content = this._contentCache.get(key);
        if (content === void 0) {
          content = null;
          const script = this._findScript(location.scriptUrl || "");
          if (script) {
            const consumer = await this._consumerFor(script);
            if (consumer) {
              try {
                content = consumer.sourceContentFor(location.file, true);
              } catch (e) {
                content = null;
              }
            }
          }
          if (content == null && this.projectRoot) {
            const candidates = [
              path.join(this.projectRoot, location.file),
              path.join(this.projectRoot, "js", basename(location.file)),
              path.join(this.projectRoot, "game", location.file)
            ];
            for (const c of candidates) {
              try {
                if (fs.existsSync(c)) {
                  content = fs.readFileSync(c, "utf8");
                  break;
                }
              } catch (e) {
              }
            }
          }
          this._contentCache.set(key, content);
        }
        if (content == null) return null;
        const lines = content.split(/\r?\n/);
        const center = Math.max(1, location.line || 1);
        const start2 = Math.max(1, center - span);
        const end = Math.min(lines.length, center + span);
        const out = [];
        for (let n = start2; n <= end; n++) {
          out.push({ n, text: lines[n - 1] === void 0 ? "" : lines[n - 1], hit: n === center });
        }
        return { startLine: start2, endLine: end, lines: out, totalLines: lines.length };
      }
      // 给异常对象补上 codeLocation + 源码片段
      async resolveAnomaly(anomaly) {
        const out = { ...anomaly };
        try {
          let locations = [];
          if (anomaly.stack) {
            locations = await this.resolveStack(anomaly.stack, 6);
          } else if (anomaly.url && anomaly.line !== void 0 && anomaly.line !== null) {
            locations = [await this.resolveFrame({
              url: anomaly.url,
              line: anomaly.line,
              column: anomaly.column || 0,
              lineBase: 0
            })];
          }
          if (locations.length) {
            out.frames = locations;
            out.codeLocation = locations[0];
            out.snippet = await this.snippet(locations[0]);
          }
        } catch (e) {
          out.resolveError = e.message;
        }
        return out;
      }
      async resolveAnomalies(list) {
        const out = [];
        for (const a of list || []) out.push(await this.resolveAnomaly(a));
        return out;
      }
      dispose() {
        if (this._off) {
          try {
            this._off();
          } catch (e) {
          }
          this._off = null;
        }
        for (const p of this._consumers.values()) {
          Promise.resolve(p).then((c) => c && c.destroy && c.destroy()).catch(() => null);
        }
        this._consumers.clear();
        this.started = false;
      }
    };
    module2.exports = { SourceResolver, parseInlineMap };
  }
});

// lib/coverage.js
var require_coverage = __commonJS({
  "lib/coverage.js"(exports2, module2) {
    var CoverageCollector = class {
      constructor(client, opts = {}) {
        this.client = client;
        this.resolver = opts.resolver || null;
        this.running = false;
        this.lastCapture = null;
        this.lastSummary = null;
        this.startedAt = null;
      }
      async start() {
        if (this.resolver && !this.resolver.started) await this.resolver.start().catch(() => null);
        await this.client.send("Profiler.enable");
        await this.client.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
        this.running = true;
        this.startedAt = (/* @__PURE__ */ new Date()).toISOString();
        return { started: true, at: this.startedAt };
      }
      async take() {
        const capture = await this.client.send("Profiler.takePreciseCoverage", {}, 2e4);
        this.lastCapture = capture;
        return capture;
      }
      // 只读快照：不重置计数，用于探索过程中观察覆盖率增益，避免影响最终汇总
      async peek() {
        try {
          return await this.client.send("Profiler.getBestEffortCoverage", {}, 2e4);
        } catch (e) {
          return this.take();
        }
      }
      async stop() {
        if (!this.running && this.lastCapture) return this.lastCapture;
        let capture = null;
        try {
          capture = await this.take();
        } catch (e) {
          capture = null;
        }
        try {
          await this.client.send("Profiler.stopPreciseCoverage");
        } catch (e) {
        }
        this.running = false;
        if (capture) this.lastCapture = capture;
        return this.lastCapture;
      }
      // 函数覆盖并集：takePreciseCoverage 每次会重置计数，单次快照会丢失之前执行过的函数，
      // 因此探索过程中把多轮快照累加到一个 Set 里，才能得到「本轮新增覆盖」。
      functionUnion(capture, acc) {
        const out = acc || { total: /* @__PURE__ */ new Set(), covered: /* @__PURE__ */ new Set() };
        const cap = capture || this.lastCapture;
        if (!cap || !Array.isArray(cap.result)) return out;
        const hasAnyMap = cap.result.some((item) => {
          const s = this._scriptOf(item);
          return !!(s && s.sourceMapURL);
        });
        for (const item of cap.result) {
          const script = this._scriptOf(item);
          const url = script && script.url || item.url || "";
          if (hasAnyMap) {
            if (!script || !script.sourceMapURL) continue;
          } else if (!url || /(__dev__|asdebug|WAGameSubContext|gameContext)/i.test(url)) {
            continue;
          }
          for (const fn of item.functions || []) {
            const startOffset = fn.ranges && fn.ranges.length ? fn.ranges[0].startOffset || 0 : 0;
            const key = `${item.scriptId}:${startOffset}`;
            out.total.add(key);
            if ((fn.ranges || []).some((r) => r.count > 0)) out.covered.add(key);
          }
        }
        return out;
      }
      async summarize(capture) {
        const cap = capture || this.lastCapture;
        if (!cap || !Array.isArray(cap.result)) {
          const empty = { scripts: 0, files: [], totals: emptyTotals(), uncoveredFunctions: [] };
          this.lastSummary = empty;
          return empty;
        }
        const files = /* @__PURE__ */ new Map();
        const get = (file) => {
          if (!files.has(file)) {
            files.set(file, {
              file,
              totalFunctions: 0,
              coveredFunctions: 0,
              execLines: /* @__PURE__ */ new Set(),
              coveredLines: /* @__PURE__ */ new Set(),
              uncoveredSet: /* @__PURE__ */ new Set(),
              uncoveredFunctions: [],
              totalBranches: 0,
              coveredBranches: 0,
              partialBranches: []
            });
          }
          return files.get(file);
        };
        let totalFunctions = 0;
        let coveredFunctions = 0;
        let totalBranches = 0;
        let coveredBranches = 0;
        const hasAnyMap = cap.result.some((item) => {
          const s = this._scriptOf(item);
          return !!(s && s.sourceMapURL);
        });
        for (const item of cap.result) {
          const script = this._scriptOf(item);
          const url = script && script.url || item.url || "";
          if (hasAnyMap) {
            if (!script || !script.sourceMapURL) continue;
          } else if (!url || /(__dev__|asdebug|WAGameSubContext|gameContext)/i.test(url)) {
            continue;
          }
          for (const fn of item.functions || []) {
            totalFunctions += 1;
            const covered = (fn.ranges || []).some((r) => r.count > 0);
            if (covered) coveredFunctions += 1;
            const startLoc = await this._mapOffset(script, fn.ranges && fn.ranges.length ? fn.ranges[0].startOffset : 0);
            const file = startLoc ? startLoc.file : item.url || "<anonymous>";
            const agg = get(file);
            agg.totalFunctions += 1;
            if (covered) agg.coveredFunctions += 1;
            if (!covered && startLoc) {
              const endLoc = await this._mapOffset(
                script,
                Math.max(0, (fn.ranges[0].endOffset || 1) - 1)
              );
              agg.uncoveredFunctions.push({
                name: fn.functionName || "(anonymous)",
                line: startLoc.line,
                column: startLoc.column,
                endLine: endLoc && endLoc.line ? endLoc.line : startLoc.line,
                mapped: !!startLoc.mapped
              });
            }
            const ranges = (fn.ranges || []).slice().sort((a, b) => {
              const la = (a.endOffset || 0) - (a.startOffset || 0);
              const lb = (b.endOffset || 0) - (b.startOffset || 0);
              return lb - la;
            });
            for (const r of ranges) {
              const a = await this._mapOffset(script, r.startOffset || 0);
              const b = await this._mapOffset(script, Math.max(0, (r.endOffset || 1) - 1));
              if (!a) continue;
              const from = a.line;
              const to = b && b.line >= a.line ? b.line : a.line;
              for (let ln = from; ln <= to; ln++) {
                agg.execLines.add(ln);
                if ((r.count || 0) > 0) {
                  if (!agg.uncoveredSet.has(ln)) agg.coveredLines.add(ln);
                } else {
                  agg.uncoveredSet.add(ln);
                  agg.coveredLines.delete(ln);
                }
              }
            }
            const rawRanges = fn.ranges || [];
            if (rawRanges.length > 1) {
              const span = (x) => (x.endOffset || 0) - (x.startOffset || 0);
              for (let bi = 1; bi < rawRanges.length; bi++) {
                const r = rawRanges[bi];
                let parent = null;
                for (let pj = 0; pj < rawRanges.length; pj++) {
                  const p = rawRanges[pj];
                  if (pj !== bi && p.startOffset <= r.startOffset && p.endOffset >= r.endOffset && (!parent || span(p) < span(parent))) parent = p;
                }
                const status = (r.count || 0) === 0 ? "untaken" : parent && r.count < parent.count ? "partial" : "taken";
                agg.totalBranches += 1;
                if (status === "taken") {
                  agg.coveredBranches += 1;
                } else {
                  const a = await this._mapOffset(script, r.startOffset || 0);
                  agg.partialBranches.push({
                    status,
                    line: a ? a.line : 0,
                    column: a ? a.column : 0,
                    count: r.count || 0,
                    parentCount: parent ? parent.count || 0 : null,
                    fn: fn.functionName || "(anonymous)"
                  });
                }
              }
            }
          }
        }
        const outFiles = [];
        const uncoveredFunctions = [];
        for (const agg of files.values()) {
          const exec = agg.execLines.size;
          const cov = agg.coveredLines.size;
          const fileRow = {
            file: agg.file,
            totalFunctions: agg.totalFunctions,
            coveredFunctions: agg.coveredFunctions,
            functionPct: pct(agg.coveredFunctions, agg.totalFunctions),
            executableLines: exec,
            coveredLines: cov,
            linePct: pct(cov, exec),
            totalBranches: agg.totalBranches,
            coveredBranches: agg.coveredBranches,
            branchPct: pct(agg.coveredBranches, agg.totalBranches),
            partialBranches: agg.partialBranches.sort((a, b) => a.line - b.line || a.column - b.column).slice(0, 30),
            uncoveredFunctions: agg.uncoveredFunctions.sort((a, b) => a.line - b.line).slice(0, 30)
          };
          outFiles.push(fileRow);
          for (const u of fileRow.uncoveredFunctions) {
            uncoveredFunctions.push({ file: agg.file, ...u });
          }
        }
        outFiles.sort((a, b) => a.file.localeCompare(b.file));
        uncoveredFunctions.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
        let execLines = 0;
        let coveredLines = 0;
        const partialBranches = [];
        for (const agg of files.values()) {
          execLines += agg.execLines.size;
          coveredLines += agg.coveredLines.size;
          totalBranches += agg.totalBranches;
          coveredBranches += agg.coveredBranches;
          for (const b of agg.partialBranches) partialBranches.push({ file: agg.file, ...b });
        }
        partialBranches.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
        const summary = {
          capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
          scripts: cap.result.length,
          files: outFiles,
          totals: {
            totalFunctions,
            coveredFunctions,
            functionPct: pct(coveredFunctions, totalFunctions),
            executableLines: execLines,
            coveredLines,
            linePct: pct(coveredLines, execLines),
            totalBranches,
            coveredBranches,
            branchPct: pct(coveredBranches, totalBranches)
          },
          uncoveredFunctions: uncoveredFunctions.slice(0, 60),
          partialBranches: partialBranches.slice(0, 60)
        };
        this.lastSummary = summary;
        return summary;
      }
      _scriptOf(item) {
        if (this.resolver) {
          const s = this.resolver.scripts.get(item.scriptId);
          if (s) return s;
          return { scriptId: item.scriptId, url: item.url || "", sourceMapURL: "" };
        }
        return { scriptId: item.scriptId, url: item.url || "", sourceMapURL: "" };
      }
      async _mapOffset(script, offset) {
        if (!this.resolver) {
          return { file: script.url || "<anonymous>", line: 0, column: 0, mapped: false };
        }
        try {
          return await this.resolver.originalForOffset(script, offset);
        } catch (e) {
          return { file: script.url || "<anonymous>", line: 0, column: 0, mapped: false };
        }
      }
    };
    function pct(a, b) {
      if (!b) return 0;
      return Math.round(a / b * 1e3) / 10;
    }
    function emptyTotals() {
      return { totalFunctions: 0, coveredFunctions: 0, functionPct: 0, executableLines: 0, coveredLines: 0, linePct: 0, totalBranches: 0, coveredBranches: 0, branchPct: 0 };
    }
    module2.exports = { CoverageCollector };
  }
});

// lib/stategraph.js
var require_stategraph = __commonJS({
  "lib/stategraph.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var VERSION = 1;
    var GRAPH_FILE = "traces/state-graph.json";
    var ACTION_FIELDS = ["type", "x", "y", "fromX", "fromY", "toX", "toY", "holdMs"];
    function emptyGraph(entry, layout) {
      return { version: VERSION, entry: entry || null, layout: layout || null, nodes: [], edges: [], runs: [] };
    }
    function graphPath(artifactsDir, file) {
      return path.isAbsolute(file || "") ? file : path.join(artifactsDir, file || GRAPH_FILE);
    }
    function load(file) {
      if (!file || !fs.existsSync(file)) return null;
      let g;
      try {
        g = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (e) {
        throw new Error(`\u72B6\u6001\u56FE\u6587\u4EF6\u4E0D\u662F\u5408\u6CD5 JSON: ${file}`);
      }
      if (!g || g.version !== VERSION || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
        throw new Error(`\u72B6\u6001\u56FE\u6587\u4EF6\u683C\u5F0F\u4E0D\u6B63\u786E\uFF08\u9700\u8981 version ${VERSION}\uFF09: ${file}`);
      }
      return g;
    }
    function save(file, graph) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(graph, null, 2));
      return file;
    }
    function sameLayout(a, b) {
      return !!a && !!b && a.gameW === b.gameW && a.gameH === b.gameH;
    }
    var actionKey = (a) => ACTION_FIELDS.map((k) => a && a[k] === void 0 ? "" : String(a[k])).join(",");
    function fromRun(visits, graph, meta = {}) {
      const ids = /* @__PURE__ */ new Map();
      const idOf = (sig) => {
        if (!ids.has(sig)) ids.set(sig, "n" + ids.size);
        return ids.get(sig);
      };
      const nodes = Array.from(visits.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([sig, v]) => {
        idOf(sig);
        return { id: idOf(sig), sig, visits: v };
      });
      const edges = /* @__PURE__ */ new Map();
      for (const [from, list] of graph.entries()) {
        for (const e of list) {
          const action = {};
          for (const k2 of ACTION_FIELDS) if (e.action && e.action[k2] !== void 0) action[k2] = e.action[k2];
          const key = actionKey(action);
          const k = `${from}|${e.to}|${key}`;
          const hit = edges.get(k);
          if (hit) hit.count += e.count;
          else edges.set(k, { from, to: e.to, action, actionKey: key, count: e.count });
        }
      }
      const out = emptyGraph(meta.entry, meta.layout);
      for (const e of edges.values()) {
        e.from = idOf(e.from);
        e.to = idOf(e.to);
        out.edges.push(e);
      }
      out.nodes = nodes;
      if (meta.run) out.runs.push(meta.run);
      return out;
    }
    function merge(base, add) {
      if (!base || !base.nodes.length) return add;
      const out = emptyGraph(add.entry || base.entry, add.layout || base.layout);
      const ids = /* @__PURE__ */ new Map();
      const idOf = (sig) => {
        if (!ids.has(sig)) {
          ids.set(sig, "n" + ids.size);
          out.nodes.push({ id: ids.get(sig), sig, visits: 0 });
        }
        return ids.get(sig);
      };
      for (const g of [base, add]) {
        for (const n of g.nodes) {
          const id = idOf(n.sig);
          out.nodes[Number(id.slice(1))].visits += n.visits;
        }
      }
      const edges = /* @__PURE__ */ new Map();
      for (const g of [base, add]) {
        const sigOf = new Map(g.nodes.map((n) => [n.id, n.sig]));
        for (const e of g.edges) {
          const from = idOf(sigOf.get(e.from));
          const to = idOf(sigOf.get(e.to));
          const key = actionKey(e.action);
          const k = `${from}|${to}|${key}`;
          const hit = edges.get(k);
          if (hit) hit.count += e.count;
          else edges.set(k, { from, to, action: e.action, actionKey: key, count: e.count });
        }
      }
      out.edges = Array.from(edges.values());
      out.runs = [...base.runs || [], ...add.runs || []].slice(-200);
      return out;
    }
    function toTables(graph) {
      const sigOf = new Map(graph.nodes.map((n) => [n.id, n.sig]));
      const visits = /* @__PURE__ */ new Map();
      for (const n of graph.nodes) visits.set(n.sig, n.visits);
      const graphMap = /* @__PURE__ */ new Map();
      const transitions = /* @__PURE__ */ new Map();
      for (const e of graph.edges) {
        const from = sigOf.get(e.from);
        const to = sigOf.get(e.to);
        if (!from || !to) continue;
        if (!graphMap.has(from)) graphMap.set(from, []);
        graphMap.get(from).push({ action: e.action, to, count: e.count });
        const k = from + "\u2192" + to;
        const hit = transitions.get(k);
        if (hit) hit.count += e.count;
        else transitions.set(k, { from, to, count: e.count, actions: {}, novel: 0 });
      }
      return { visits, graph: graphMap, transitions };
    }
    function analyze(graph) {
      const out = (n) => graph.edges.filter((e) => e.from === n.id);
      const inn = (n) => graph.edges.filter((e) => e.to === n.id);
      const sorted = graph.nodes.slice().sort((a, b) => a.visits - b.visits);
      const brief = (n) => ({ id: n.id, visits: n.visits, sig: n.sig });
      const deadEnds = graph.nodes.filter((n) => !out(n).length);
      const sources = graph.nodes.filter((n) => !inn(n).length);
      const orphans = deadEnds.filter((n) => !inn(n).length);
      const loops = [];
      for (const e of graph.edges) {
        if (graph.edges.some((b) => b.from === e.to && b.to === e.from)) {
          if (!loops.some((l) => l.a === e.to && l.b === e.from)) loops.push({ a: e.from, b: e.to });
        }
        if (loops.length >= 10) break;
      }
      const actionTypes = {};
      for (const e of graph.edges) {
        const t = e.action && e.action.type || "unknown";
        actionTypes[t] = (actionTypes[t] || 0) + e.count;
      }
      return {
        version: graph.version,
        entry: graph.entry,
        layout: graph.layout,
        runs: (graph.runs || []).length,
        seeds: [...new Set((graph.runs || []).map((r) => r.seed))],
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length,
        deadEnds: deadEnds.sort((a, b) => a.visits - b.visits).slice(0, 20).map(brief),
        deadEndCount: deadEnds.length,
        sources: sources.slice(0, 20).map(brief),
        orphans: orphans.slice(0, 20).map(brief),
        rareNodes: sorted.slice(0, 10).map(brief),
        topNodes: sorted.slice(-10).reverse().map(brief),
        hubs: graph.nodes.map((n) => ({ n, k: out(n).length })).sort((a, b) => b.k - a.k).slice(0, 5).map((x) => ({ id: x.n.id, visits: x.n.visits, outgoing: x.k, sig: x.n.sig })),
        loops,
        actionTypes,
        topEdges: graph.edges.slice().sort((a, b) => b.count - a.count).slice(0, 20).map((e) => ({ from: e.from, to: e.to, action: e.action, count: e.count }))
      };
    }
    function generateCases(graph, opts = {}) {
      const maxCases = opts.maxCases > 0 ? opts.maxCases : 10;
      const maxSteps = opts.maxSteps > 0 ? opts.maxSteps : 12;
      const hasIn = new Set(graph.edges.map((e) => e.to));
      const targets = graph.nodes.filter((n) => hasIn.has(n.id)).sort((a, b) => a.visits - b.visits);
      const cases = [];
      const seen = /* @__PURE__ */ new Set();
      for (const t of targets) {
        if (cases.length >= maxCases) break;
        const prev = /* @__PURE__ */ new Map([[t.id, null]]);
        const queue = [t.id];
        let start2 = null;
        while (queue.length) {
          const cur2 = queue.shift();
          if (!hasIn.has(cur2)) {
            start2 = cur2;
            break;
          }
          for (const e of graph.edges) {
            if (e.to !== cur2 || prev.has(e.from)) continue;
            prev.set(e.from, { via: e, next: cur2 });
            queue.push(e.from);
          }
        }
        if (!start2 || seen.has(start2)) continue;
        const steps = [];
        let cur = start2;
        while (prev.get(cur)) {
          const p = prev.get(cur);
          steps.push(p.via.action);
          cur = p.next;
        }
        if (!steps.length || steps.length > maxSteps) continue;
        const key = JSON.stringify(steps);
        if (seen.has(key)) continue;
        seen.add(key);
        cases.push({
          title: `\u5230\u8FBE ${t.id}\uFF08\u8BBF\u95EE ${t.visits} \u6B21\uFF09`,
          from: start2,
          to: t.id,
          toVisits: t.visits,
          toSig: t.sig,
          steps: steps.length,
          actions: steps.map((a, i) => ({ i, type: a.type, x: a.x, y: a.y, fromX: a.fromX, fromY: a.fromY, toX: a.toX, toY: a.toY, holdMs: a.holdMs }))
        });
      }
      return { cases, total: cases.length, nodeCount: graph.nodes.length };
    }
    module2.exports = { VERSION, GRAPH_FILE, emptyGraph, graphPath, load, save, sameLayout, fromRun, merge, toTables, analyze, generateCases };
  }
});

// lib/explore.js
var require_explore = __commonJS({
  "lib/explore.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { sleep } = require_driver();
    var sg = require_stategraph();
    var lastGraph = null;
    function mulberry32(seed) {
      let a = seed >>> 0;
      return function() {
        a = a + 1831565813 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
      };
    }
    var ANOMALY_COOLDOWN_MS = 3e3;
    var WARN_KINDS = /* @__PURE__ */ new Set(["consoleWarn"]);
    function rand(min, max, rng = Math.random) {
      return Math.round(min + rng() * (max - min));
    }
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    var ACTION_PROFILES = {
      generic: { tapChance: 0.3, swipeChance: 0.2, longPressChance: 0.05 },
      shooter: { tapChance: 0.15, swipeChance: 0.1, longPressChance: 0 },
      runner: { tapChance: 0.1, swipeChance: 0.5, longPressChance: 0 },
      match3: { tapChance: 0.7, swipeChance: 0.3, longPressChance: 0 },
      card: { tapChance: 0.85, swipeChance: 0.05, longPressChance: 0.1 },
      idle: { tapChance: 0.9, swipeChance: 0.05, longPressChance: 0.05 }
    };
    function stableStringify(v) {
      if (v === null || typeof v !== "object") return JSON.stringify(v);
      if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
      const keys = Object.keys(v).sort();
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
    }
    function hash32(str) {
      let h = 2166136261;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }
    function stateSignature(s, hash, opts = {}) {
      if (opts.custom) {
        const body = stableStringify(s);
        return `s:${hash32(body).toString(16)}|h:${hash || "-"}`;
      }
      const go = s && typeof s.isGameOver === "boolean" ? s.isGameOver : "na";
      const score = s && typeof s.score === "number" ? Math.floor(s.score / 5) : "na";
      const frame = s && typeof s.frame === "number" ? Math.floor(s.frame / 60) : "na";
      return `go:${go}|score:${score}|frame:${frame}|h:${hash || "-"}`;
    }
    async function runExplore(driver, opts = {}) {
      const seconds = opts.seconds ?? 20;
      const maxActions = opts.maxActions ?? 0;
      const intervalMs = opts.intervalMs ?? 220;
      const tracer = opts.tracer || null;
      const resolver = opts.resolver || null;
      const coverage = opts.coverage || null;
      const coverageGuided = opts.coverageGuided !== false && !!coverage;
      const perf = opts.perf || null;
      const invariants = opts.invariants || null;
      const strictWarnings = opts.strictWarnings === true;
      const stateExpr = opts.stateExpr || null;
      const gameOverExpr = opts.gameOverExpr || null;
      const playerExpr = opts.playerExpr || null;
      const dragFrom = opts.dragFrom || null;
      const profileName = ACTION_PROFILES[opts.actionProfile] ? opts.actionProfile : "generic";
      const profile = ACTION_PROFILES[profileName];
      const swipeChance = opts.swipeChance === void 0 ? profile.swipeChance : Number(opts.swipeChance);
      const longPressChance = opts.longPressChance === void 0 ? profile.longPressChance : Number(opts.longPressChance);
      const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
      const lpChance = clamp01(longPressChance);
      const tapChance = clamp01(profile.tapChance * (1 - lpChance));
      const swipeEff = Math.min(clamp01(swipeChance), Math.max(0, 1 - lpChance - tapChance));
      const readState = () => stateExpr ? driver.state(stateExpr) : driver.state();
      const log = opts.onLog || (() => {
      });
      const artifactsDir = driver.artifactsDir;
      const seed = opts.seed == null ? Date.now() >>> 0 : Number(opts.seed) >>> 0;
      const rng = mulberry32(seed);
      const graphFile = sg.graphPath(artifactsDir, opts.graphFile);
      const base = `traces/explore-${stamp()}`;
      const actionsFile = path.join(artifactsDir, base + ".json");
      fs.mkdirSync(path.dirname(actionsFile), { recursive: true });
      const actions = [];
      const states = [];
      const anomalies = [];
      const warnings = [];
      const lastAnomalyAt = /* @__PURE__ */ new Map();
      const seenSignatures = /* @__PURE__ */ new Set();
      const seenHashes = /* @__PURE__ */ new Set();
      const transitions = /* @__PURE__ */ new Map();
      let savedGraph = null;
      let layout = { gameW: 0, gameH: 0 };
      let graphResume = "none";
      let graphResumeError = null;
      const priorVisits = /* @__PURE__ */ new Map();
      const savedSigs = /* @__PURE__ */ new Set();
      const visits = /* @__PURE__ */ new Map();
      const graph = /* @__PURE__ */ new Map();
      const goal = opts.goal && typeof opts.goal.expr === "string" ? opts.goal : null;
      const goalMaxHops = goal && goal.maxHops > 0 ? goal.maxHops : 6;
      const goalStat = { expr: goal ? goal.expr : null, reached: false, plans: 0, hops: 0, deviated: 0, checks: 0, maxHops: goalMaxHops };
      let skipPlanOnce = false;
      const addEdge = (from, action, to) => {
        if (!from || !to || !action || from === to) return;
        let list = graph.get(from);
        if (!list) graph.set(from, list = []);
        const hit = list.find((e) => e.to === to && e.action.type === action.type && e.action.x === action.x && e.action.y === action.y && e.action.toX === action.toX && e.action.toY === action.toY);
        if (hit) hit.count += 1;
        else if (list.length < 60) list.push({ action, to, count: 1 });
      };
      const planToRarest = (from) => {
        const queue = [{ node: from, path: [] }];
        const seen = /* @__PURE__ */ new Set([from]);
        let best = null;
        while (queue.length) {
          const { node, path: path2 } = queue.shift();
          if (path2.length >= goalMaxHops) break;
          for (const e of graph.get(node) || []) {
            if (seen.has(e.to)) continue;
            seen.add(e.to);
            const next = path2.concat(e);
            const v = visits.get(e.to) || 0;
            if (!best || v < best.visits) best = { path: next, visits: v };
            queue.push({ node: e.to, path: next });
          }
        }
        return best;
      };
      const isGoalReached = async () => {
        if (!goal) return false;
        goalStat.checks += 1;
        try {
          return await driver.eval(goal.expr) === true;
        } catch (e) {
          return false;
        }
      };
      const perform = async (a) => {
        if (a.type === "drag") await driver.dragGame({ x: a.fromX, y: a.fromY }, { x: a.toX, y: a.toY }, { steps: 3, stepMs: 12 });
        else if (a.type === "longPress") await driver.longPressGame(a.x, a.y, { holdMs: a.holdMs });
        else await driver.tapGame(a.x, a.y);
      };
      let prevSig = null;
      let lastAction = null;
      const recordAnomaly = async (kind, detail = {}, force = false) => {
        const now = Date.now();
        if (!force && now - (lastAnomalyAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null;
        lastAnomalyAt.set(kind, now);
        const shotName = `shots/anomaly-${kind}-${now}.png`;
        let shotSaved = null;
        try {
          await driver.screenshot({ file: shotName });
          shotSaved = path.join(artifactsDir, shotName);
        } catch (e) {
        }
        const ev = { t: (/* @__PURE__ */ new Date()).toISOString(), kind, ...detail, screenshot: shotSaved };
        anomalies.push(ev);
        return ev;
      };
      const t0 = Date.now();
      let taps = 0;
      let drags = 0;
      let restarts = 0;
      let maxScore = 0;
      let stateFailures = 0;
      let lastHash = "";
      let lastHashAt = 0;
      let sameHash = 0;
      let lastFrame = null;
      let frozenSince = 0;
      let lastScore = null;
      let fpsSamples = [];
      let lastFrameSample = null;
      const covUnion = { total: /* @__PURE__ */ new Set(), covered: /* @__PURE__ */ new Set() };
      let covStartCount = null;
      let covLastCount = null;
      let covGainTotal = 0;
      let covSnapshots = 0;
      let lastCovAt = 0;
      let sweepMode = false;
      let cells = [];
      const takeCoverage = async () => {
        if (!coverage || typeof coverage.functionUnion !== "function") return null;
        try {
          const cap = typeof coverage.peek === "function" ? await coverage.peek() : await coverage.take();
          coverage.functionUnion(cap, covUnion);
          return { covered: covUnion.covered.size, total: covUnion.total.size };
        } catch (e) {
          return null;
        }
      };
      try {
        const L = await driver.layout();
        layout = { gameW: L.gameW, gameH: L.gameH };
        if (opts.resume === true) {
          const saved = (() => {
            try {
              return sg.load(graphFile);
            } catch (e) {
              graphResumeError = e.message;
              return null;
            }
          })();
          if (graphResumeError) graphResume = "graph_invalid";
          else if (!saved) graphResume = "no_saved_graph";
          else if (!sg.sameLayout(saved.layout, layout)) graphResume = "graph_layout_mismatch";
          else {
            savedGraph = saved;
            const t = sg.toTables(saved);
            for (const [k, v] of t.visits) {
              visits.set(k, v);
              priorVisits.set(k, v);
            }
            for (const n of saved.nodes) savedSigs.add(n.sig);
            for (const e of t.graph) graph.set(e[0], e[1]);
            for (const e of t.transitions) transitions.set(e[0], e[1]);
            graphResume = "resumed";
            log(`[explore] \u7EED\u8DD1\u5DF2\u52A0\u8F7D\u72B6\u6001\u56FE ${saved.nodes.length} \u4E2A\u8282\u70B9 / ${saved.edges.length} \u6761\u8FB9`);
          }
        }
        const start2 = await readState().catch(() => null);
        log(`[explore] \u5F00\u59CB target=${driver.cdp.target.url} canvas=${L.gameW}x${L.gameH} profile=${profileName}`);
        const play = { x0: 40, x1: L.gameW - 40, y0: 100, y1: L.gameH - 120 };
        const restartPoint = {
          x: opts.restartX === void 0 ? L.gameW / 2 : opts.restartX,
          y: opts.restartY === void 0 ? L.gameH * 0.66 : opts.restartY
        };
        const grid = { cols: 3, rows: 4 };
        const cellW = (play.x1 - play.x0) / grid.cols;
        const cellH = (play.y1 - play.y0) / grid.rows;
        if (coverageGuided) {
          for (let ry = 0; ry < grid.rows; ry++) {
            for (let rx = 0; rx < grid.cols; rx++) {
              cells.push({
                id: `${rx},${ry}`,
                rx,
                ry,
                cx: play.x0 + cellW * (rx + 0.5),
                cy: play.y0 + cellH * (ry + 0.5),
                attempts: 0,
                gain: 0,
                novel: 0
              });
            }
          }
          const first = await takeCoverage();
          if (first) {
            covStartCount = first.covered;
            covLastCount = first.covered;
            log(`[explore] \u8986\u76D6\u7387\u8D77\u70B9 ${first.covered}/${first.total}`);
          }
        }
        const pickCell = () => {
          if (!cells.length) return null;
          if (sweepMode || rng() >= 0.2) {
            const sorted = cells.slice().sort((a, b) => a.attempts - b.attempts || b.gain - a.gain);
            return sorted[0];
          }
          return cells[Math.floor(rng() * cells.length)];
        };
        const deadline = Date.now() + seconds * 1e3;
        let i = 0;
        while (Date.now() < deadline && (maxActions === 0 || i < maxActions)) {
          let s;
          try {
            s = await readState();
            if (s === null || typeof s !== "object") s = { value: s };
            stateFailures = 0;
          } catch (e) {
            stateFailures++;
            if (stateFailures >= 5) {
              await recordAnomaly("state_unavailable", { brief: e.message });
              break;
            }
            await sleep(300);
            continue;
          }
          if (tracer) {
            let fresh = [];
            try {
              fresh = await tracer.sync();
            } catch (e) {
              fresh = [];
            }
            for (const ev of fresh) {
              if (WARN_KINDS.has(ev.kind) && !strictWarnings) {
                warnings.push(ev);
                continue;
              }
              await recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true);
            }
          }
          if (invariants) {
            try {
              const inv = await invariants.check(driver);
              for (const v of inv.violations) {
                await recordAnomaly("invariant_violation", {
                  brief: `${v.message}\uFF08${v.name}\uFF09`,
                  expr: v.expr,
                  severity: v.severity,
                  error: v.error
                });
              }
            } catch (e) {
            }
          }
          if (perf) {
            try {
              await perf.sample(s);
            } catch (e) {
            }
          }
          if (typeof s.score === "number") maxScore = Math.max(maxScore, s.score);
          if (typeof s.frame === "number") {
            if (lastFrame !== null && s.frame === lastFrame) {
              if (!frozenSince) frozenSince = Date.now();
              else if (Date.now() - frozenSince > 1500) {
                await recordAnomaly("frame_frozen", { frame: s.frame, stuckMs: Date.now() - frozenSince });
                frozenSince = 0;
              }
            } else {
              frozenSince = 0;
            }
            lastFrame = s.frame;
          }
          const frameValue = typeof s.frame === "number" ? s.frame : s && s.render && typeof s.render.frames === "number" ? s.render.frames : null;
          if (frameValue !== null) {
            const now = Date.now();
            if (lastFrameSample && frameValue > lastFrameSample.frame) {
              const fps = (frameValue - lastFrameSample.frame) * 1e3 / Math.max(1, now - lastFrameSample.at);
              if (fps > 0 && fps < 600) fpsSamples.push(fps);
            }
            lastFrameSample = { frame: frameValue, at: now };
          }
          if (typeof s.score === "number") {
            if (lastScore !== null && s.score < lastScore) {
              await recordAnomaly("score_regression", { from: lastScore, to: s.score });
            }
            lastScore = s.score;
          }
          let hash = lastHash;
          if (Date.now() - lastHashAt >= 500) {
            lastHashAt = Date.now();
            try {
              const shot = await driver.screenshot();
              const h = driver.screenHash(shot);
              hash = h.hash;
              if (h.mean < 8 && h.std < 5) await recordAnomaly("black_screen", { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) });
              else if (h.mean > 247 && h.std < 5) await recordAnomaly("white_screen", { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) });
              if (hash === lastHash) {
                sameHash++;
                if (sameHash >= 8) {
                  await recordAnomaly("screen_frozen", { unchangedSamples: sameHash });
                  sameHash = 0;
                }
              } else {
                sameHash = 0;
                lastHash = hash;
              }
            } catch (e) {
              await recordAnomaly("screenshot_failed", { brief: e.message });
            }
          }
          let isGameOver = typeof s.isGameOver === "boolean" ? s.isGameOver : false;
          if (s.isGameOver === void 0 && gameOverExpr) {
            try {
              isGameOver = await driver.eval(gameOverExpr) === true;
            } catch (e) {
            }
          }
          const sig = stateSignature(s, hash, { custom: !!stateExpr });
          const novel = !seenSignatures.has(sig);
          const newHash = !!hash && !seenHashes.has(hash);
          seenSignatures.add(sig);
          if (hash) seenHashes.add(hash);
          if (prevSig && lastAction) {
            const key = prevSig + "\u2192" + sig;
            let edge = transitions.get(key);
            if (!edge && transitions.size < 800) {
              edge = { from: prevSig, to: sig, count: 0, actions: {}, novel: 0 };
              transitions.set(key, edge);
            }
            if (edge) {
              edge.count += 1;
              const aKey = lastAction.type + (lastAction.cell ? "@" + lastAction.cell : "");
              edge.actions[aKey] = (edge.actions[aKey] || 0) + 1;
              if (novel) edge.novel += 1;
            }
          }
          visits.set(sig, (visits.get(sig) || 0) + 1);
          addEdge(prevSig, lastAction, sig);
          if (goal && await isGoalReached()) {
            goalStat.reached = true;
            actions.push({ i, t: Date.now(), type: "goal", signature: sig, score: typeof s.score === "number" ? s.score : null });
            log(`[explore] \u76EE\u6807\u8FBE\u6210\uFF1A${goal.expr}`);
            break;
          }
          const planned = goal && !skipPlanOnce && !isGameOver ? planToRarest(sig) : null;
          if (planned && planned.path.length && planned.visits < (visits.get(sig) || 0)) {
            const plan = planned.path;
            {
              let cur = sig;
              goalStat.plans += 1;
              for (const step of plan) {
                await perform(step.action);
                await sleep(intervalMs);
                let ns = await readState().catch(() => null);
                if (ns === null || typeof ns !== "object") ns = { value: ns };
                const nsig = stateSignature(ns, hash, { custom: !!stateExpr });
                const nNovel = !seenSignatures.has(nsig);
                seenSignatures.add(nsig);
                visits.set(nsig, (visits.get(nsig) || 0) + 1);
                addEdge(cur, step.action, nsig);
                goalStat.hops += 1;
                actions.push({
                  i,
                  t: Date.now(),
                  ...step.action,
                  signature: nsig,
                  directed: true,
                  planned: true,
                  novel: nNovel,
                  reward: nNovel ? 1 : 0
                });
                if (await isGoalReached()) {
                  goalStat.reached = true;
                  break;
                }
                if (nsig !== step.to) {
                  goalStat.deviated += 1;
                  break;
                }
                cur = nsig;
              }
              if (goalStat.reached) break;
              prevSig = null;
              lastAction = null;
              skipPlanOnce = true;
              i += 1;
              continue;
            }
          }
          skipPlanOnce = false;
          const reward = (novel ? 1 : 0) + (newHash ? 1 : 0) + (isGameOver ? 0 : 0.2);
          let action;
          let cell = null;
          if (isGameOver) {
            action = { type: "restart", x: restartPoint.x, y: restartPoint.y };
            await driver.tapGame(restartPoint.x, restartPoint.y);
            restarts += 1;
            taps += 1;
            lastScore = null;
            frozenSince = 0;
            await sleep(300);
          } else {
            cell = pickCell();
            const jitterX = Math.round(cellW * 0.25);
            const jitterY = Math.round(cellH * 0.25);
            const clampX = (v) => Math.max(play.x0, Math.min(play.x1, v));
            const clampY = (v) => Math.max(play.y0, Math.min(play.y1, v));
            const targetX = cell ? clampX(Math.round(cell.cx + rand(-jitterX, jitterX, rng))) : rand(play.x0, play.x1, rng);
            const targetY = cell ? clampY(Math.round(cell.cy + rand(-jitterY, jitterY, rng))) : rand(play.y0, play.y1, rng);
            if (cell) cell.attempts += 1;
            let player = s && s.player;
            if ((!player || typeof player.x !== "number") && playerExpr) {
              try {
                player = await driver.eval(playerExpr);
              } catch (e) {
                player = null;
              }
            }
            const hasPlayer = !!(player && typeof player.x === "number");
            const playerDriven = hasPlayer && (profileName === "generic" || profileName === "shooter" || profileName === "runner");
            const playerCenter = hasPlayer ? { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 } : null;
            const roll = rng();
            if (roll < lpChance) {
              const holdMs = 600 + rand(0, 400, rng);
              action = { type: "longPress", x: targetX, y: targetY, holdMs, cell: cell ? cell.id : null };
              await driver.longPressGame(targetX, targetY, { holdMs });
              taps += 1;
            } else if (roll < lpChance + tapChance) {
              action = { type: "tap", x: targetX, y: targetY, cell: cell ? cell.id : null };
              await driver.tapGame(targetX, targetY);
              taps += 1;
            } else if (playerDriven && dragFrom !== "cell" && dragFrom !== "random") {
              const from = playerCenter;
              const to = { x: targetX, y: targetY };
              action = { type: "drag", fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, cell: cell ? cell.id : null };
              await driver.dragGame(from, to, { steps: 3, stepMs: 12 });
              drags += 1;
            } else if (roll < lpChance + tapChance + swipeEff) {
              let from;
              if (dragFrom === "player" && hasPlayer) {
                from = playerCenter;
              } else if (profileName === "runner" && dragFrom !== "cell") {
                from = { x: targetX, y: play.y1 };
              } else if (profileName === "match3" || dragFrom === "cell") {
                from = { x: targetX, y: targetY };
              } else {
                from = { x: rand(play.x0, play.x1, rng), y: rand(play.y0, play.y1, rng) };
              }
              let to = { x: targetX, y: targetY };
              if (dragFrom !== "player" && (profileName === "match3" || dragFrom === "cell")) {
                to = { x: clampX(targetX + (rng() < 0.5 ? cellW : -cellW)), y: targetY };
              } else if (dragFrom !== "player" && profileName === "runner") {
                to = { x: targetX, y: play.y0 + rand(0, Math.round(cellH), rng) };
              }
              if (Math.abs(to.x - from.x) < 2 && Math.abs(to.y - from.y) < 2) {
                to = { x: clampX(from.x + rand(-80, 80, rng)), y: clampY(from.y + rand(-80, 80, rng)) };
              }
              action = { type: "drag", fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, cell: cell ? cell.id : null };
              await driver.dragGame(from, to, { steps: 3, stepMs: 12 });
              drags += 1;
            } else {
              action = { type: "tap", x: targetX, y: targetY, cell: cell ? cell.id : null };
              await driver.tapGame(targetX, targetY);
              taps += 1;
            }
          }
          actions.push({
            i,
            t: Date.now(),
            ...action,
            score: typeof s.score === "number" ? s.score : null,
            isGameOver,
            signature: sig,
            novel,
            reward: Math.round(reward * 100) / 100
          });
          states.push({ i, signature: sig, score: s.score, frame: s.frame, isGameOver });
          prevSig = sig;
          lastAction = action;
          i += 1;
          if (coverageGuided && (i % 4 === 0 || Date.now() - lastCovAt >= 1200)) {
            lastCovAt = Date.now();
            const cov = await takeCoverage();
            if (cov) {
              covSnapshots += 1;
              const prev = covLastCount == null ? cov.covered : covLastCount;
              const gain = Math.max(0, cov.covered - prev);
              covLastCount = cov.covered;
              covGainTotal += gain;
              const last = actions[actions.length - 1];
              if (gain > 0) {
                if (cell) {
                  cell.gain += gain;
                  cell.novel += 1;
                }
                if (last) {
                  last.coverageGain = gain;
                  last.reward = Math.round((last.reward + gain) * 100) / 100;
                }
                log(`[explore] \u8986\u76D6\u7387 +${gain} \u2192 ${cov.covered}/${cov.total}`);
              } else if (!sweepMode && covSnapshots >= 5) {
                sweepMode = true;
                log("[explore] \u8986\u76D6\u7387\u505C\u6EDE\uFF0C\u5207\u6362\u4E3A\u7F51\u683C\u626B\u63CF");
              }
            }
          }
          if (i % 10 === 0) {
            log(`[explore] ${i} \u52A8\u4F5C \xB7 \u72B6\u6001 ${seenSignatures.size} \u79CD \xB7 \u5F02\u5E38 ${anomalies.length}`);
          }
          await sleep(intervalMs);
        }
      } catch (e) {
        await recordAnomaly("fatal", { brief: e.message, stack: e.stack });
      } finally {
        let finalState = null;
        try {
          finalState = await readState();
        } catch (e) {
          finalState = null;
        }
        const fpsAvg = fpsSamples.length ? Math.round(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length * 10) / 10 : null;
        let performance = { fpsAvg, fpsSamples: fpsSamples.length };
        if (perf) {
          try {
            const ps = perf.summary();
            performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg };
          } catch (e) {
          }
        }
        const nodes = new Set(states.map((x) => x.signature));
        const outgoing = /* @__PURE__ */ new Set();
        for (const e of transitions.values()) outgoing.add(e.from);
        const deadEnds = Array.from(nodes).filter((n) => !outgoing.has(n)).slice(0, 20);
        const topTransitions = Array.from(transitions.values()).sort((a, b) => b.count - a.count).slice(0, 50);
        const stateGraph = { nodeCount: nodes.size, edgeCount: transitions.size, deadEnds, topTransitions };
        const summary = {
          at: (/* @__PURE__ */ new Date()).toISOString(),
          mode: "explore",
          actionProfile: profileName,
          customState: !!stateExpr,
          durationMs: Date.now() - t0,
          actions: actions.length,
          taps,
          drags,
          restarts,
          uniqueStates: seenSignatures.size,
          uniqueFrames: seenHashes.size,
          warningCount: warnings.length,
          warnings: warnings.slice(0, 30),
          stateGraph,
          maxScore,
          finalScore: finalState ? finalState.score : null,
          anomalyCount: anomalies.length,
          anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
          performance,
          coverageDelta: coverageGuided ? {
            enabled: true,
            from: covStartCount,
            to: covLastCount,
            gain: covGainTotal,
            snapshots: covSnapshots,
            sweepMode,
            cells: cells.map((c) => ({ id: c.id, attempts: c.attempts, gain: c.gain }))
          } : { enabled: false },
          goal: goal ? { ...goalStat } : void 0,
          seed,
          actionsFile,
          stateGraph: {
            ...stateGraph,
            resume: graphResume,
            resumeError: graphResumeError || void 0,
            // 本次运行的签名里不在落盘图中的个数；续跑成功时它衡量的是「这次新走了多少状态」
            newNodes: Array.from(seenSignatures).filter((x) => !savedSigs.has(x)).length
          }
        };
        let enriched = anomalies;
        if (resolver) {
          try {
            enriched = await resolver.resolveAnomalies(anomalies);
          } catch (e) {
            enriched = anomalies;
          }
        }
        summary.anomalies = enriched;
        if (tracer) summary.trace = tracer.all();
        summary.stateGraph.graphFile = graphFile;
        try {
          const own = /* @__PURE__ */ new Map();
          for (const x of seenSignatures) {
            const n = (visits.get(x) || 0) - (priorVisits.get(x) || 0);
            if (n > 0) own.set(x, n);
          }
          const runGraph = sg.fromRun(own, graph, { entry: driver.cdp.target.url, layout, run: { at: summary.at, seed, actions: actions.length, resume: graphResume } });
          const full = savedGraph ? sg.merge(savedGraph, runGraph) : runGraph;
          sg.save(graphFile, full);
          lastGraph = { graph: full, file: graphFile };
          summary.stateGraph.saved = { nodes: full.nodes.length, edges: full.edges.length, runs: full.runs.length };
        } catch (e) {
          summary.stateGraph.saveError = e.message;
        }
        try {
          fs.writeFileSync(
            actionsFile,
            JSON.stringify(
              {
                version: 1,
                createdAt: summary.at,
                target: driver.cdp.target.url,
                layout,
                options: {
                  seconds,
                  maxActions,
                  intervalMs,
                  actionProfile: profileName,
                  dragFrom,
                  swipeChance,
                  longPressChance,
                  stateExpr,
                  gameOverExpr,
                  playerExpr
                },
                summary,
                actions,
                states,
                anomalies: enriched
              },
              null,
              2
            )
          );
        } catch (e) {
          summary.actionsFileError = e.message;
        }
        return summary;
      }
    }
    async function replayActions(driver, file, opts = {}) {
      const abs = path.isAbsolute(file) ? file : path.join(driver.artifactsDir, file);
      const data = JSON.parse(fs.readFileSync(abs, "utf8"));
      const list = Array.isArray(data) ? data : data.actions || [];
      const speed = opts.speed || 1;
      const stopOnError = opts.stopOnError !== false;
      const tracer = opts.tracer || null;
      const results = [];
      const t0 = Date.now();
      let lastT = list.length ? list[0].t : Date.now();
      for (const a of list) {
        const gap = Math.min(2e3, Math.max(0, (a.t || lastT) - lastT));
        lastT = a.t || lastT;
        if (gap > 0) await sleep(Math.round(gap / speed));
        try {
          if (a.type === "drag") {
            await driver.dragGame({ x: a.fromX, y: a.fromY }, { x: a.toX, y: a.toY }, { steps: 3, stepMs: 12 });
          } else if (a.type === "longPress") {
            await driver.longPressGame(a.x, a.y, { holdMs: a.holdMs || 700 });
          } else {
            await driver.tapGame(a.x, a.y);
          }
          let state = null;
          try {
            state = await driver.state();
          } catch (e) {
            state = null;
          }
          results.push({ i: a.i, ok: true, state: state ? { score: state.score, isGameOver: state.isGameOver } : null });
        } catch (e) {
          results.push({ i: a.i, ok: false, error: e.message });
          if (stopOnError) break;
        }
      }
      const anomalies = tracer ? tracer.all() : [];
      return {
        replayed: results.length,
        total: list.length,
        durationMs: Date.now() - t0,
        ok: results.every((r) => r.ok),
        results,
        anomalies
      };
    }
    module2.exports = { runExplore, replayActions, stateSignature, getLastGraph: () => lastGraph };
  }
});

// lib/cluster.js
var require_cluster = __commonJS({
  "lib/cluster.js"(exports2, module2) {
    var LEVEL_ORDER = { high: 3, medium: 2, low: 1 };
    var LEVEL_BY_KIND = {
      onError: "high",
      jsException: "high",
      unhandledRejection: "high",
      consoleError: "medium",
      networkError: "medium",
      networkFail: "medium",
      socketError: "medium",
      memoryWarning: "medium",
      frame_frozen: "high",
      screen_frozen: "high",
      black_screen: "high",
      white_screen: "high",
      score_regression: "medium",
      restart_failed: "medium",
      touch_not_received: "high",
      state_unavailable: "high",
      visual_issue: "medium",
      fatal: "high",
      consoleWarn: "low",
      resourceError: "medium",
      audioError: "medium",
      storageError: "medium",
      adError: "medium",
      loginError: "medium",
      invariant_violation: "high",
      lifecycle_issue: "high",
      soak_heap_growth: "medium",
      soak_low_fps: "medium",
      preflight_missing_api: "high",
      preflight_slow_start: "medium",
      checkpoint_mismatch: "medium",
      emulate_layout_issue: "high",
      fuzz_deadzone: "low",
      fuzz_action_failed: "medium",
      screenshot_failed: "low"
    };
    function normalizeMessage(message) {
      return String(message || "").replace(/0x[0-9a-f]+/gi, "0xX").replace(/\d+/g, "N").replace(/\s+/g, " ").trim().slice(0, 180);
    }
    function suggestion(title, detail, confidence) {
      return { title, detail, confidence: confidence === void 0 ? 0.6 : confidence };
    }
    function snippetLine(cluster) {
      const lines = cluster.snippet && cluster.snippet.lines || [];
      const hit = lines.find((l) => l.hit);
      return hit ? hit.text.trim() : "";
    }
    function suggestFixes(cluster) {
      const kind = cluster.kind;
      const loc = cluster.location ? `${cluster.location.file}:${cluster.location.line}` : null;
      const at = loc ? `\u5728 ${loc}` : "";
      const lineText = snippetLine(cluster);
      const excerpt = lineText ? `\uFF08\u5F53\u524D\u884C\uFF1A${lineText}\uFF09` : "";
      const msg = (cluster.messages || []).join(" ").toLowerCase();
      const out = [];
      if (kind === "onError" || kind === "jsException") {
        if (/is not a function|not a function/.test(msg)) {
          out.push(suggestion("\u8C03\u7528\u76EE\u6807\u4E0D\u662F\u51FD\u6570", `${at} \u68C0\u67E5\u88AB\u8C03\u7528\u5BF9\u8C61\u662F\u5426\u5DF2\u6B63\u786E\u52A0\u8F7D/\u5BFC\u51FA\uFF0C\u6216\u5728\u8FD0\u884C\u671F\u88AB\u66FF\u6362\u4E3A\u7A7A\u3002${excerpt}`, loc ? 0.75 : 0.5));
        } else if (/cannot read propert|is not an object|reading '|undefined|null/.test(msg)) {
          out.push(suggestion("\u7A7A\u503C/\u672A\u521D\u59CB\u5316\u8BBF\u95EE", `${at} \u5728\u8BBF\u95EE\u5C5E\u6027\u524D\u5224\u7A7A\u6216\u521D\u59CB\u5316\uFF1B\u786E\u8BA4\u8BE5\u5BF9\u8C61\u5728\u573A\u666F\u5207\u6362/\u91CD\u5F00\u540E\u662F\u5426\u88AB\u91CD\u7F6E\u3002${excerpt}`, loc ? 0.78 : 0.55));
        }
        out.push(suggestion("\u6309\u5806\u6808\u9996\u5E27\u6392\u67E5", loc ? `\u4ECE ${loc} \u5F00\u59CB\u5411\u4E0A\u68C0\u67E5\u8C03\u7528\u94FE\uFF0C\u786E\u8BA4\u5165\u53C2\u4E0E\u751F\u547D\u5468\u671F\u65F6\u5E8F\u3002` : "\u7ED3\u5408\u5F02\u5E38\u5806\u6808\u9996\u5E27\u4E0E\u6E90\u7801\u7247\u6BB5\u4EBA\u5DE5\u786E\u8BA4\u3002", loc ? 0.65 : 0.4));
        return out;
      }
      if (kind === "unhandledRejection") {
        out.push(suggestion("\u8865\u5168\u5F02\u6B65\u9519\u8BEF\u5904\u7406", `${at} \u4E3A Promise \u94FE\u8865 catch/finally\uFF0C\u91CD\u70B9\u68C0\u67E5\u7F51\u7EDC\u3001\u8D44\u6E90\u52A0\u8F7D\u4E0E\u767B\u5F55\u7B49\u5931\u8D25\u5206\u652F\u3002`, 0.7));
        return out;
      }
      if (kind === "consoleError") {
        out.push(suggestion("\u5B9A\u4F4D\u88AB\u6355\u83B7\u7684\u5F02\u5E38", `${at} \u627E\u5230\u6253\u5370 error \u7684\u4F4D\u7F6E\uFF0C\u786E\u8BA4\u5F02\u5E38\u662F\u5426\u88AB\u541E\u6389\u5BFC\u81F4\u540E\u7EED\u72B6\u6001\u4E0D\u4E00\u81F4\u3002`, 0.55));
        return out;
      }
      if (kind === "networkError" || kind === "networkFail" || kind === "socketError") {
        out.push(suggestion("\u68C0\u67E5\u7F51\u7EDC\u914D\u7F6E", "\u6838\u5BF9\u8BF7\u6C42\u57DF\u540D\u767D\u540D\u5355\u3001HTTPS \u8BC1\u4E66\u3001\u8D85\u65F6\u4E0E\u9274\u6743\uFF1B\u5F31\u7F51\u4E0B\u5E94\u6709\u91CD\u8BD5\u4E0E\u964D\u7EA7\u3002", 0.7));
        return out;
      }
      if (kind === "frame_frozen" || kind === "screen_frozen") {
        out.push(suggestion("\u6392\u67E5\u4E3B\u5FAA\u73AF\u963B\u585E", `${at} \u68C0\u67E5\u540C\u6B65\u91CD\u8BA1\u7B97\u3001\u6B7B\u5FAA\u73AF\u6216\u5927\u5BF9\u8C61\u5E8F\u5217\u5316\uFF1B\u5728\u5E27\u5FAA\u73AF\u5185\u52A0\u8017\u65F6\u6253\u70B9\u3002${excerpt}`, 0.72));
        return out;
      }
      if (kind === "black_screen" || kind === "white_screen") {
        out.push(suggestion("\u68C0\u67E5\u6E32\u67D3\u521D\u59CB\u5316", "\u786E\u8BA4\u9996\u5C4F\u8D44\u6E90\u52A0\u8F7D\u6210\u529F\u3001\u6E32\u67D3\u4E0A\u4E0B\u6587\u521B\u5EFA\u6210\u529F\uFF0C\u5E76\u4E3A\u52A0\u8F7D\u5931\u8D25\u63D0\u4F9B\u515C\u5E95 UI\u3002", 0.7));
        return out;
      }
      if (kind === "memoryWarning") {
        out.push(suggestion("\u964D\u4F4E\u5185\u5B58\u5360\u7528", "\u91CA\u653E\u4E0D\u518D\u4F7F\u7528\u7684\u7EB9\u7406/\u97F3\u9891\uFF0C\u590D\u7528\u5BF9\u8C61\u6C60\uFF0C\u907F\u514D\u6BCF\u5E27\u521B\u5EFA\u4E34\u65F6\u5BF9\u8C61\u3002", 0.7));
        return out;
      }
      if (kind === "touch_not_received") {
        out.push(suggestion("\u68C0\u67E5\u8F93\u5165\u94FE\u8DEF", "\u786E\u8BA4\u89E6\u6478\u4E8B\u4EF6\u7ED1\u5B9A\u6B63\u786E\u3001UI \u5C42\u7EA7\u6CA1\u6709\u62E6\u622A\u3001\u89E6\u63A7\u5750\u6807\u504F\u79FB\u4E0E\u753B\u5E03\u5C3A\u5BF8\u5339\u914D\u3002", 0.72));
        return out;
      }
      if (kind === "score_regression") {
        out.push(suggestion("\u68C0\u67E5\u8BA1\u5206\u72B6\u6001", `${at} \u786E\u8BA4\u5206\u6570\u662F\u5426\u5728\u975E\u91CD\u5F00\u8DEF\u5F84\u88AB\u9519\u8BEF\u91CD\u7F6E\uFF0C\u4F8B\u5982\u573A\u666F\u5207\u6362\u6216\u72B6\u6001\u673A\u56DE\u9000\u3002`, 0.65));
        return out;
      }
      if (kind === "restart_failed") {
        out.push(suggestion("\u68C0\u67E5\u91CD\u5F00\u6D41\u7A0B", "\u786E\u8BA4\u91CD\u5F00\u6309\u94AE\u547D\u4E2D\u3001\u573A\u666F\u91CD\u7F6E\u903B\u8F91\u4E0E\u72B6\u6001\u673A\u90FD\u80FD\u56DE\u5230\u521D\u59CB\u72B6\u6001\u3002", 0.65));
        return out;
      }
      if (kind === "visual_issue") {
        out.push(suggestion("\u5BF9\u6BD4\u89C6\u89C9\u57FA\u7EBF", "\u5BF9\u6BD4\u57FA\u7EBF\u56FE\u5BF9\u5E94\u533A\u57DF\uFF0C\u68C0\u67E5\u5E03\u5C40\u3001\u7D20\u6750\u52A0\u8F7D\u4E0E\u5206\u8FA8\u7387\u9002\u914D\u3002", 0.6));
        return out;
      }
      if (kind === "fatal" || kind === "state_unavailable") {
        out.push(suggestion("\u5148\u6062\u590D\u8FD0\u884C\u73AF\u5883", "\u6E38\u620F\u4E0A\u4E0B\u6587\u53EF\u80FD\u5DF2\u9500\u6BC1\u6216\u5D29\u6E83\uFF1B\u7528 wxgame_replay \u590D\u73B0\uFF0C\u518D\u4ECE\u5806\u6808\u9996\u5E27\u6392\u67E5\u3002", 0.6));
        return out;
      }
      if (kind === "consoleWarn") {
        out.push(suggestion("\u68C0\u67E5\u544A\u8B66\u5185\u5BB9", "\u544A\u8B66\u901A\u5E38\u4EE3\u8868\u5373\u5C06\u5931\u6548\u7684\u7528\u6CD5\u6216\u53EF\u4F18\u5316\u70B9\uFF1B\u786E\u8BA4\u662F\u5426\u547D\u4E2D\u5DF2\u5E9F\u5F03 API\u3001\u8D85\u65F6\u6216\u964D\u7EA7\u903B\u8F91\u3002", 0.5));
        return out;
      }
      if (kind === "resourceError") {
        out.push(suggestion("\u68C0\u67E5\u8D44\u6E90\u52A0\u8F7D", "\u786E\u8BA4\u56FE\u7247\u8DEF\u5F84\u3001CDN \u57DF\u540D\u767D\u540D\u5355\u4E0E CORS\uFF1B\u8D44\u6E90\u5931\u8D25\u8981\u6709\u5360\u4F4D\u56FE\u6216\u515C\u5E95\uFF0C\u907F\u514D\u754C\u9762\u7A7A\u6D1E\u3002", 0.72));
        return out;
      }
      if (kind === "audioError") {
        out.push(suggestion("\u68C0\u67E5\u97F3\u9891\u8D44\u6E90", "\u786E\u8BA4\u97F3\u9891\u683C\u5F0F\uFF08mp3/aac\uFF09\u4E0E\u8DEF\u5F84\u53EF\u8BBF\u95EE\uFF1B\u64AD\u653E\u5931\u8D25\u65F6\u5E94\u6709\u9759\u97F3\u515C\u5E95\u4E14\u4E0D\u5F71\u54CD\u4E3B\u6D41\u7A0B\u3002", 0.7));
        return out;
      }
      if (kind === "storageError") {
        out.push(suggestion("\u68C0\u67E5\u672C\u5730\u5B58\u50A8", "\u786E\u8BA4\u5B58\u50A8\u952E\u503C\u5408\u6CD5\u3001\u5BB9\u91CF\u672A\u8D85\u9650\uFF1B\u8BFB\u5199\u5931\u8D25\u8981\u515C\u5E95\u4E3A\u5185\u5B58\u6001\uFF0C\u907F\u514D\u6D41\u7A0B\u4E2D\u65AD\u3002", 0.68));
        return out;
      }
      if (kind === "adError") {
        out.push(suggestion("\u68C0\u67E5\u5E7F\u544A\u63A5\u5165", "\u786E\u8BA4\u5E7F\u544A\u4F4D ID\u3001\u521D\u59CB\u5316\u65F6\u673A\u4E0E\u9891\u6B21\u9650\u5236\uFF1B\u5E7F\u544A\u5931\u8D25\u4E0D\u80FD\u963B\u585E\u6E38\u620F\u4E3B\u6D41\u7A0B\u3002", 0.66));
        return out;
      }
      if (kind === "loginError") {
        out.push(suggestion("\u68C0\u67E5\u767B\u5F55\u6D41\u7A0B", "\u786E\u8BA4 wx.login \u6210\u529F\u8FD4\u56DE code\u3001\u540E\u7AEF\u6362\u7968\u5931\u8D25\u6709\u91CD\u8BD5\u4E0E\u6E38\u5BA2\u6001\u515C\u5E95\u3002", 0.7));
        return out;
      }
      if (kind === "invariant_violation") {
        out.push(suggestion("\u5B9A\u4F4D\u4E0D\u53D8\u91CF\u5931\u8D25", `${at} \u8BE5\u4E1A\u52A1\u7EA6\u675F\u5728\u67D0\u6B65\u64CD\u4F5C\u540E\u88AB\u6253\u7834\uFF1B\u7ED3\u5408 expr \u4E0E\u5F53\u65F6\u7684\u6E38\u620F\u72B6\u6001\u590D\u73B0\u3002${excerpt}`, 0.75));
        return out;
      }
      if (kind === "lifecycle_issue") {
        out.push(suggestion("\u68C0\u67E5\u751F\u547D\u5468\u671F\u5904\u7406", "\u524D\u540E\u53F0\u5207\u6362/\u5185\u5B58\u544A\u8B66/\u97F3\u9891\u4E2D\u65AD\u65F6\uFF0C\u6682\u505C\u4E0E\u6062\u590D\u903B\u8F91\u8981\u5E42\u7B49\uFF0C\u4E14\u4E0D\u5F97\u8BA9\u5E27\u5FAA\u73AF\u505C\u6446\u3002", 0.7));
        return out;
      }
      if (kind === "soak_heap_growth") {
        out.push(suggestion("\u6392\u67E5\u5185\u5B58\u589E\u957F", "\u957F\u7A33\u671F\u95F4\u5806\u5185\u5B58\u6301\u7EED\u4E0A\u6DA8\uFF0C\u68C0\u67E5\u6BCF\u5E27\u4E34\u65F6\u5BF9\u8C61\u3001\u7EB9\u7406/\u97F3\u9891\u91CA\u653E\u4E0E\u4E8B\u4EF6\u76D1\u542C\u662F\u5426\u672A\u89E3\u7ED1\u3002", 0.72));
        return out;
      }
      if (kind === "soak_low_fps") {
        out.push(suggestion("\u6392\u67E5\u957F\u7A33\u6027\u80FD", "\u957F\u65F6\u95F4\u8FD0\u884C\u540E\u5E27\u7387\u504F\u4F4E\uFF0C\u68C0\u67E5\u5BF9\u8C61\u6C60\u3001\u6E32\u67D3\u6279\u6B21\u4E0E GC \u6296\u52A8\u3002", 0.65));
        return out;
      }
      if (kind === "preflight_missing_api") {
        out.push(suggestion("\u8865\u9F50 API \u517C\u5BB9", "\u7F3A\u5C11\u5FC5\u9700 wx API \u4F1A\u5BFC\u81F4\u4F4E\u7248\u672C\u57FA\u7840\u5E93\u76F4\u63A5\u767D\u5C4F\uFF1B\u6309\u57FA\u7840\u5E93\u7248\u672C\u505A\u80FD\u529B\u68C0\u6D4B\u4E0E\u964D\u7EA7\u3002", 0.75));
        return out;
      }
      if (kind === "preflight_slow_start") {
        out.push(suggestion("\u4F18\u5316\u542F\u52A8\u6027\u80FD", "\u9996\u5E27\u8017\u65F6\u8FC7\u957F\u591A\u7531\u9996\u5305\u8D44\u6E90\u8FC7\u5927\u3001\u540C\u6B65\u521D\u59CB\u5316\u8FC7\u591A\u5BFC\u81F4\uFF1B\u62C6\u5206\u52A0\u8F7D\u5E76\u7ED9\u51FA\u52A0\u8F7D\u6001\u3002", 0.68));
        return out;
      }
      if (kind === "checkpoint_mismatch") {
        out.push(suggestion("\u6838\u5BF9\u89C6\u89C9\u57FA\u7EBF", "\u68C0\u67E5\u5E03\u5C40/\u7D20\u6750/\u5206\u8FA8\u7387\u9002\u914D\u662F\u5426\u53D8\u5316\uFF1B\u786E\u8BA4\u662F\u9884\u671F\u6539\u52A8\u540E\u518D\u66F4\u65B0\u68C0\u67E5\u70B9\u57FA\u7EBF\u3002", 0.6));
        return out;
      }
      if (kind === "emulate_layout_issue") {
        out.push(suggestion("\u68C0\u67E5\u591A\u5206\u8FA8\u7387\u9002\u914D", "\u5207\u6362\u8BBE\u5907\u5C3A\u5BF8\u540E\u753B\u5E03\u8BFB\u53D6\u5931\u8D25\uFF0C\u68C0\u67E5\u9002\u914D\u5C42\u5BF9 windowInfo/\u5B89\u5168\u533A\u7684\u5904\u7406\u3002", 0.7));
        return out;
      }
      if (kind === "fuzz_deadzone") {
        out.push(suggestion("\u68C0\u67E5\u70B9\u51FB\u54CD\u5E94", "\u8FD9\u4E9B\u5750\u6807\u8FDE\u7EED\u70B9\u51FB\u753B\u9762\u65E0\u53D8\u5316\uFF0C\u53EF\u80FD\u662F\u53EF\u70B9\u51FB\u533A\u57DF\u8FC7\u5C0F\u3001\u88AB\u906E\u6321\u6216\u4E8B\u4EF6\u672A\u7ED1\u5B9A\u3002", 0.55));
        return out;
      }
      out.push(suggestion("\u7ED3\u5408\u5B9A\u4F4D\u4EBA\u5DE5\u786E\u8BA4", loc ? `${at}${excerpt}` : "\u8865\u5145\u5806\u6808\u4FE1\u606F\u540E\u518D\u5224\u65AD\u3002", loc ? 0.5 : 0.3));
      return out;
    }
    function clusterAnomalies(anomalies = []) {
      const map = /* @__PURE__ */ new Map();
      let seq = 0;
      for (const a of anomalies) {
        if (!a) continue;
        const loc = a.codeLocation || {};
        const file = loc.file || a.url || "";
        const line = loc.line != null ? loc.line : a.line != null ? a.line : "";
        const key = [a.kind, file, line, normalizeMessage(a.message || a.brief || "")].join("|");
        let c = map.get(key);
        if (!c) {
          c = {
            id: `C${++seq}`,
            kind: a.kind,
            level: LEVEL_BY_KIND[a.kind] || "low",
            count: 0,
            firstAt: a.at || a.t || null,
            lastAt: null,
            location: loc.file ? { file: loc.file, line: loc.line, column: loc.column } : a.url ? { file: a.url, line: a.line, column: a.column } : null,
            messages: [],
            frames: a.frames || [],
            snippet: a.snippet || null,
            screenshots: [],
            suggestions: []
          };
          map.set(key, c);
        }
        c.count += 1;
        c.lastAt = a.at || a.t || c.lastAt;
        const msg = String(a.message || a.brief || "").trim();
        if (msg && c.messages.indexOf(msg) < 0 && c.messages.length < 3) c.messages.push(msg);
        if (a.screenshot) c.screenshots.push(a.screenshot);
        if (!c.snippet && a.snippet) c.snippet = a.snippet;
        if ((!c.frames || !c.frames.length) && a.frames && a.frames.length) c.frames = a.frames;
      }
      const list = Array.from(map.values());
      for (const c of list) c.suggestions = suggestFixes(c);
      list.sort((a, b) => (LEVEL_ORDER[b.level] || 0) - (LEVEL_ORDER[a.level] || 0) || b.count - a.count);
      return list;
    }
    module2.exports = { clusterAnomalies, suggestFixes, normalizeMessage, LEVEL_BY_KIND };
  }
});

// lib/perf.js
var require_perf = __commonJS({
  "lib/perf.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    function round1(n) {
      return Math.round(n * 10) / 10;
    }
    function percentile(sorted, p) {
      if (!sorted.length) return null;
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
      return sorted[idx];
    }
    var PerfSampler = class {
      constructor(driver, opts = {}) {
        this.driver = driver;
        this.heapIntervalMs = opts.heapIntervalMs || 2e3;
        this.maxSamples = opts.maxSamples || 400;
        this.fpsSamples = [];
        this.heaps = [];
        this.lastFrame = null;
        this.lastFrameAt = 0;
        this.lastHeapAt = 0;
        this.cdpOk = false;
        this.startedAt = null;
      }
      async start() {
        this.startedAt = (/* @__PURE__ */ new Date()).toISOString();
        try {
          await this.driver.cdp.send("Performance.enable");
          this.cdpOk = true;
        } catch (e) {
          this.cdpOk = false;
        }
        return { started: true, heap: this.cdpOk, at: this.startedAt };
      }
      // 每次轮询调用：用帧号增量估算 FPS，并按间隔抓取堆内存
      // 帧号优先取游戏自身 frame，没有时回退渲染探针帧数，保证任意玩法都能算 FPS
      async sample(state) {
        const now = Date.now();
        const frameValue = state && typeof state.frame === "number" ? state.frame : state && state.render && typeof state.render.frames === "number" ? state.render.frames : null;
        if (frameValue !== null) {
          if (this.lastFrame !== null && frameValue > this.lastFrame) {
            const fps = (frameValue - this.lastFrame) * 1e3 / Math.max(1, now - this.lastFrameAt);
            if (fps > 0 && fps < 600) {
              this.fpsSamples.push(round1(fps));
              if (this.fpsSamples.length > this.maxSamples) this.fpsSamples.shift();
            }
          }
          this.lastFrame = frameValue;
          this.lastFrameAt = now;
        }
        if (this.cdpOk && now - this.lastHeapAt >= this.heapIntervalMs) {
          this.lastHeapAt = now;
          try {
            const r = await this.driver.cdp.send("Performance.getMetrics", {}, 4e3);
            const map = {};
            for (const m of r && r.metrics || []) map[m.name] = m.value;
            const used = map.JSHeapUsedSize;
            if (typeof used === "number" && used > 0) {
              this.heaps.push(used);
              if (this.heaps.length > this.maxSamples) this.heaps.shift();
            }
          } catch (e) {
          }
        }
      }
      summary() {
        const fps = this.fpsSamples.slice().sort((a, b) => a - b);
        const fpsAvg = fps.length ? round1(fps.reduce((a, b) => a + b, 0) / fps.length) : null;
        const heaps = this.heaps.slice().sort((a, b) => a - b);
        const heapAvg = heaps.length ? heaps.reduce((a, b) => a + b, 0) / heaps.length : null;
        return {
          fpsAvg,
          fpsMin: fps.length ? fps[0] : null,
          fpsP5: percentile(fps, 0.05),
          fpsP95: percentile(fps, 0.95),
          fpsSamples: fps.length,
          heapUsedAvgMB: heapAvg == null ? null : round1(heapAvg / 1048576),
          heapUsedMaxMB: heaps.length ? round1(heaps[heaps.length - 1] / 1048576) : null,
          heapSamples: heaps.length,
          sampledAt: (/* @__PURE__ */ new Date()).toISOString(),
          startedAt: this.startedAt
        };
      }
    };
    function baselinePath(artifactsDir) {
      return path.join(artifactsDir, "baselines", "perf-baseline.json");
    }
    function loadBaseline(file) {
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        return data && data.performance ? data : null;
      } catch (e) {
        return null;
      }
    }
    function saveBaseline(file, performance, meta = {}) {
      const data = {
        at: (/* @__PURE__ */ new Date()).toISOString(),
        ...meta,
        performance: performance || null
      };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
      return file;
    }
    function comparePerf(current, baseline, opts = {}) {
      const fpsDropPct = opts.fpsDropPct === void 0 ? 15 : opts.fpsDropPct;
      const heapGrowPct = opts.heapGrowPct === void 0 ? 30 : opts.heapGrowPct;
      const regressions = [];
      const base = baseline && baseline.performance ? baseline.performance : null;
      if (!current) {
        return { comparable: false, regressions, thresholds: { fpsDropPct, heapGrowPct }, note: "\u5F53\u524D\u8FD0\u884C\u6CA1\u6709\u6027\u80FD\u6570\u636E" };
      }
      if (!base) {
        return {
          comparable: false,
          regressions,
          thresholds: { fpsDropPct, heapGrowPct },
          note: '\u5C1A\u65E0\u6027\u80FD\u57FA\u7EBF\uFF0C\u53EF\u7528 wxgame_perf {action:"baseline"} \u4FDD\u5B58'
        };
      }
      if (current.fpsAvg != null && base.fpsAvg != null && base.fpsAvg > 0) {
        const drop = (base.fpsAvg - current.fpsAvg) / base.fpsAvg * 100;
        if (drop > fpsDropPct) {
          regressions.push({
            metric: "fpsAvg",
            baseline: base.fpsAvg,
            current: current.fpsAvg,
            deltaPct: round1(drop),
            level: "high",
            message: `\u5E73\u5747 FPS \u4ECE ${base.fpsAvg} \u964D\u5230 ${current.fpsAvg}\uFF08-${round1(drop)}%\uFF09`
          });
        }
      }
      if (current.heapUsedAvgMB != null && base.heapUsedAvgMB != null && base.heapUsedAvgMB > 0) {
        const grow = (current.heapUsedAvgMB - base.heapUsedAvgMB) / base.heapUsedAvgMB * 100;
        if (grow > heapGrowPct) {
          regressions.push({
            metric: "heapUsedAvgMB",
            baseline: base.heapUsedAvgMB,
            current: current.heapUsedAvgMB,
            deltaPct: round1(grow),
            level: "medium",
            message: `\u5E73\u5747\u5806\u5185\u5B58\u4ECE ${base.heapUsedAvgMB}MB \u6DA8\u5230 ${current.heapUsedAvgMB}MB\uFF08+${round1(grow)}%\uFF09`
          });
        }
      }
      return {
        comparable: true,
        regressions,
        thresholds: { fpsDropPct, heapGrowPct },
        baselineAt: baseline.at || null,
        baselineMode: baseline.mode || null
      };
    }
    async function setCpuThrottle(driver, rate) {
      const r = Math.max(1, Math.min(20, Number(rate) || 1));
      await driver.cdp.send("Emulation.setCPUThrottlingRate", { rate: r });
      return { cpuThrottleRate: r, throttled: r > 1 };
    }
    async function getCpuThrottle(driver) {
      try {
        const res = await driver.cdp.send("Emulation.getCPUThrottlingRate");
        return { cpuThrottleRate: res && res.rate || 1 };
      } catch (e) {
        return { cpuThrottleRate: 1 };
      }
    }
    async function profileCpu(driver, { seconds = 5, topN = 10, resolver = null, saveFile = null } = {}) {
      const cdp = driver.cdp;
      await cdp.send("Profiler.enable", {}, 5e3);
      try {
        await cdp.send("Profiler.setSamplingInterval", { interval: 1e3 }, 5e3);
      } catch (e) {
      }
      await cdp.send("Profiler.start", {}, 5e3);
      await new Promise((r2) => setTimeout(r2, Math.max(1, seconds) * 1e3));
      const r = await cdp.send("Profiler.stop", {}, 15e3);
      const prof = r && r.profile;
      if (!prof || !Array.isArray(prof.nodes) || !prof.samples || !prof.samples.length) {
        return { ok: false, reason: "Profiler \u672A\u8FD4\u56DE\u91C7\u6837\u6570\u636E\uFF08\u5185\u6838\u53EF\u80FD\u4E0D\u652F\u6301 Profiler \u57DF\uFF09" };
      }
      const selfUs = /* @__PURE__ */ new Map();
      const deltas = prof.timeDeltas || [];
      let totalMs = 0;
      for (let i = 0; i < prof.samples.length; i++) {
        const dt = deltas[i] == null ? 0 : Math.min(deltas[i], 1e5);
        totalMs += dt / 1e3;
        const id = prof.samples[i];
        selfUs.set(id, (selfUs.get(id) || 0) + dt / 1e3);
      }
      const nodesById = /* @__PURE__ */ new Map();
      for (const n of prof.nodes) nodesById.set(n.id, n);
      const BUCKETS = { "(idle)": "idleMs", "(program)": "programMs", "(garbage collector)": "gcMs" };
      const bucketMs = {};
      const ranked = [...selfUs.entries()].filter(([id]) => {
        const cf = (nodesById.get(id) || {}).callFrame || {};
        const fn = cf.functionName || "";
        if (BUCKETS[fn]) {
          bucketMs[BUCKETS[fn]] = round1((bucketMs[BUCKETS[fn]] || 0) + selfUs.get(id));
          return false;
        }
        return true;
      }).sort((a, b) => b[1] - a[1]).slice(0, Math.max(1, topN));
      const top = [];
      for (const [id, ms] of ranked) {
        const n = nodesById.get(id);
        const cf = n && n.callFrame || {};
        const fn = cf.functionName || "(anonymous)";
        const url = cf.url || "";
        const entry = {
          fn,
          file: url || "<anonymous>",
          line: (cf.lineNumber == null ? 0 : cf.lineNumber) + 1,
          // callFrame 是 0 基
          selfMs: round1(ms),
          selfPct: totalMs > 0 ? Math.round(ms / totalMs * 1e3) / 10 : null
        };
        if (resolver && url) {
          try {
            const res = await resolver.resolveFrame({ url, line: cf.lineNumber || 0, column: cf.columnNumber || 0, functionName: fn });
            if (res) {
              entry.sourceFile = res.file;
              entry.sourceLine = res.line;
              entry.mapped = !!res.mapped;
            }
          } catch (e) {
          }
        }
        top.push(entry);
      }
      const out = {
        ok: true,
        seconds: Math.max(1, seconds),
        samples: prof.samples.length,
        totalMs: round1(totalMs),
        ...bucketMs,
        top
      };
      if (saveFile) {
        try {
          fs.mkdirSync(path.dirname(saveFile), { recursive: true });
          fs.writeFileSync(saveFile, JSON.stringify(prof));
          out.profileFile = saveFile;
          out.profileNote = "\u5B8C\u6574 .cpuprofile \u5DF2\u843D\u76D8\uFF0C\u53EF\u62D6\u8FDB Chrome DevTools Performance \u9762\u677F\u67E5\u770B\u706B\u7130\u56FE";
        } catch (e) {
        }
      }
      return out;
    }
    module2.exports = { PerfSampler, baselinePath, loadBaseline, saveBaseline, comparePerf, setCpuThrottle, getCpuThrottle, profileCpu };
  }
});

// lib/report.js
var require_report = __commonJS({
  "lib/report.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { clusterAnomalies } = require_cluster();
    var { comparePerf } = require_perf();
    function esc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    function xmlEsc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
    }
    function fmtTime(iso) {
      if (!iso) return "-";
      try {
        const d = new Date(iso);
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      } catch (e) {
        return String(iso);
      }
    }
    var KIND_RULES = {
      onError: { level: "high", reason: "\u8FD0\u884C\u65F6\u629B\u51FA\u4E86\u672A\u6355\u83B7\u9519\u8BEF\uFF08wx.onError\uFF09\uFF0C\u901A\u5E38\u662F\u67D0\u4E2A\u56DE\u8C03\u6216\u8BA1\u65F6\u5668\u91CC\u7684\u903B\u8F91\u5F02\u5E38\u3002" },
      jsException: { level: "high", reason: "\u51FA\u73B0\u672A\u6355\u83B7 JS \u5F02\u5E38\uFF0C\u68C0\u67E5 codeLocation \u6307\u5411\u7684\u51FD\u6570\u4E0E\u8C03\u7528\u94FE\u3002" },
      unhandledRejection: { level: "high", reason: "\u5B58\u5728\u672A\u5904\u7406\u7684 Promise \u62D2\u7EDD\uFF0C\u68C0\u67E5\u5F02\u6B65\u8BF7\u6C42/\u52A0\u8F7D\u5931\u8D25\u5206\u652F\u662F\u5426\u7F3A\u5C11 catch\u3002" },
      consoleError: { level: "medium", reason: "\u63A7\u5236\u53F0\u8F93\u51FA\u4E86 error \u7EA7\u522B\u65E5\u5FD7\uFF0C\u53EF\u80FD\u662F\u88AB\u6355\u83B7\u4F46\u672A\u6B63\u786E\u5904\u7406\u7684\u5F02\u5E38\u3002" },
      networkError: { level: "medium", reason: "\u7F51\u7EDC\u8BF7\u6C42\u8FD4\u56DE\u975E 2xx\uFF0C\u68C0\u67E5\u63A5\u53E3\u5730\u5740\u3001\u9274\u6743\u4E0E\u5F31\u7F51\u91CD\u8BD5\u3002" },
      networkFail: { level: "medium", reason: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u68C0\u67E5\u57DF\u540D\u767D\u540D\u5355\u3001\u8BC1\u4E66\u4E0E\u8D85\u65F6\u5904\u7406\u3002" },
      socketError: { level: "medium", reason: "WebSocket \u8FDE\u63A5\u5F02\u5E38\uFF0C\u68C0\u67E5\u957F\u8FDE\u63A5\u5FC3\u8DF3\u4E0E\u91CD\u8FDE\u903B\u8F91\u3002" },
      frame_frozen: { level: "high", reason: "\u5E27\u53F7\u957F\u65F6\u95F4\u4E0D\u63A8\u8FDB\uFF0C\u4E3B\u5FAA\u73AF\u53EF\u80FD\u88AB\u963B\u585E\uFF08\u6B7B\u5FAA\u73AF/\u540C\u6B65\u91CD\u8BA1\u7B97\uFF09\u3002" },
      screen_frozen: { level: "high", reason: "\u753B\u9762\u8FDE\u7EED\u591A\u6B21\u672A\u53D8\u5316\uFF0C\u53EF\u80FD\u662F\u6E32\u67D3\u505C\u6446\u6216\u903B\u8F91\u5361\u6B7B\u3002" },
      black_screen: { level: "high", reason: "\u753B\u9762\u8FD1\u5168\u9ED1\uFF0C\u68C0\u67E5\u6E32\u67D3\u521D\u59CB\u5316\u3001\u8D44\u6E90\u52A0\u8F7D\u4E0E\u5F02\u5E38\u515C\u5E95\u3002" },
      white_screen: { level: "high", reason: "\u753B\u9762\u8FD1\u5168\u767D\uFF0C\u68C0\u67E5\u9996\u5C4F\u6E32\u67D3\u4E0E\u9002\u914D\u5C42\u62A5\u9519\u3002" },
      score_regression: { level: "medium", reason: "\u5206\u6570\u51FA\u73B0\u975E\u91CD\u5F00\u5BFC\u81F4\u7684\u56DE\u9000\uFF0C\u68C0\u67E5\u8BA1\u5206\u72B6\u6001\u662F\u5426\u88AB\u9519\u8BEF\u91CD\u7F6E\u3002" },
      restart_failed: { level: "medium", reason: "\u70B9\u51FB\u91CD\u5F00\u540E\u72B6\u6001\u672A\u6062\u590D\uFF0C\u68C0\u67E5\u91CD\u5F00\u6309\u94AE\u54CD\u5E94\u4E0E\u573A\u666F\u91CD\u7F6E\u903B\u8F91\u3002" },
      touch_not_received: { level: "high", reason: "\u89E6\u6478\u4E8B\u4EF6\u6CA1\u6709\u88AB\u6E38\u620F\u6536\u5230\uFF0C\u68C0\u67E5\u8F93\u5165\u7ED1\u5B9A\u4E0E\u89E6\u63A7\u5750\u6807\u504F\u79FB\u3002" },
      state_unavailable: { level: "high", reason: "\u65E0\u6CD5\u8BFB\u53D6\u6E38\u620F\u72B6\u6001\uFF0C\u4E0A\u4E0B\u6587\u53EF\u80FD\u5DF2\u9500\u6BC1\u6216\u6E38\u620F\u5D29\u6E83\u3002" },
      memoryWarning: { level: "medium", reason: "\u6536\u5230\u5185\u5B58\u544A\u8B66\uFF0C\u68C0\u67E5\u7EB9\u7406/\u97F3\u9891\u7B49\u8D44\u6E90\u91CA\u653E\u4E0E\u5BF9\u8C61\u6C60\u3002" },
      visual_issue: { level: "medium", reason: "\u89C6\u89C9\u5224\u5B9A\u53D1\u73B0\u95EE\u9898\uFF08\u591A\u6A21\u6001\u6A21\u578B\u6216\u542F\u53D1\u5F0F\uFF09\uFF0C\u68C0\u67E5\u5BF9\u5E94\u533A\u57DF\u7684\u5E03\u5C40\u4E0E\u7D20\u6750\u3002" },
      fatal: { level: "high", reason: "\u6D4B\u8BD5\u8FC7\u7A0B\u53D1\u751F\u81F4\u547D\u9519\u8BEF\uFF0C\u8BE6\u89C1\u5806\u6808\u3002" },
      consoleWarn: { level: "low", reason: "\u63A7\u5236\u53F0\u544A\u8B66\uFF0C\u901A\u5E38\u4EE3\u8868\u5373\u5C06\u5931\u6548\u7684\u7528\u6CD5\u6216\u53EF\u4F18\u5316\u70B9\uFF1B\u9ED8\u8BA4\u4E0D\u5224\u5931\u8D25\u3002" },
      resourceError: { level: "medium", reason: "\u56FE\u7247\u8D44\u6E90\u52A0\u8F7D\u5931\u8D25\uFF0C\u53EF\u80FD\u662F\u8DEF\u5F84\u9519\u8BEF\u3001CDN \u4E0D\u53EF\u8FBE\u6216\u57DF\u540D\u672A\u52A0\u767D\u3002" },
      audioError: { level: "medium", reason: "\u97F3\u9891\u521B\u5EFA\u6216\u64AD\u653E\u5931\u8D25\uFF0C\u68C0\u67E5\u97F3\u9891\u683C\u5F0F\u3001\u8DEF\u5F84\u4E0E\u89E3\u7801\u80FD\u529B\u3002" },
      storageError: { level: "medium", reason: "\u672C\u5730\u5B58\u50A8\u8BFB\u5199\u5931\u8D25\uFF0C\u68C0\u67E5\u952E\u503C\u5408\u6CD5\u6027\u3001\u5BB9\u91CF\u4E0E\u515C\u5E95\u903B\u8F91\u3002" },
      adError: { level: "medium", reason: "\u5E7F\u544A\u7EC4\u4EF6\u62A5\u9519\uFF0C\u68C0\u67E5\u5E7F\u544A\u4F4D ID\u3001\u521D\u59CB\u5316\u65F6\u673A\u4E0E\u5931\u8D25\u515C\u5E95\u3002" },
      loginError: { level: "medium", reason: "\u767B\u5F55\u5931\u8D25\u6216\u672A\u8FD4\u56DE code\uFF0C\u68C0\u67E5\u767B\u5F55\u6D41\u7A0B\u4E0E\u6E38\u5BA2\u6001\u515C\u5E95\u3002" },
      invariant_violation: { level: "high", reason: "\u4E1A\u52A1\u4E0D\u53D8\u91CF\u5728\u67D0\u6B65\u64CD\u4F5C\u540E\u88AB\u6253\u7834\uFF0C\u8BF4\u660E\u72B6\u6001\u7BA1\u7406\u5B58\u5728\u7F3A\u9677\u3002" },
      lifecycle_issue: { level: "high", reason: "\u524D\u540E\u53F0/\u5185\u5B58\u544A\u8B66/\u97F3\u9891\u4E2D\u65AD\u7B49\u751F\u547D\u5468\u671F\u5904\u7406\u540E\u51FA\u73B0\u5F02\u5E38\u3002" },
      soak_heap_growth: { level: "medium", reason: "\u957F\u7A33\u8FD0\u884C\u671F\u95F4\u5806\u5185\u5B58\u6301\u7EED\u589E\u957F\uFF0C\u7591\u4F3C\u5185\u5B58\u6CC4\u6F0F\u3002" },
      soak_low_fps: { level: "medium", reason: "\u957F\u7A33\u8FD0\u884C\u540E\u5E27\u7387\u504F\u4F4E\uFF0C\u53EF\u80FD\u7531\u5BF9\u8C61\u6CC4\u6F0F\u6216 GC \u6296\u52A8\u5BFC\u81F4\u3002" },
      preflight_missing_api: { level: "high", reason: "\u7F3A\u5C11\u5FC5\u9700 wx API \u6216\u57FA\u7840\u5E93\u4FE1\u606F\uFF0C\u4F4E\u7248\u672C\u73AF\u5883\u53EF\u80FD\u767D\u5C4F\u6216\u529F\u80FD\u7F3A\u5931\u3002" },
      preflight_slow_start: { level: "medium", reason: "\u9996\u5E27\u8017\u65F6\u8FC7\u957F\uFF0C\u68C0\u67E5\u9996\u5305\u8D44\u6E90\u4E0E\u540C\u6B65\u521D\u59CB\u5316\u3002" },
      checkpoint_mismatch: { level: "medium", reason: "\u4E0E\u547D\u540D\u89C6\u89C9\u57FA\u7EBF\u4E0D\u4E00\u81F4\uFF0C\u68C0\u67E5\u5E03\u5C40\u3001\u7D20\u6750\u4E0E\u5206\u8FA8\u7387\u9002\u914D\u3002" },
      emulate_layout_issue: { level: "high", reason: "\u5207\u6362\u8BBE\u5907\u5C3A\u5BF8\u540E\u753B\u5E03\u8BFB\u53D6\u5F02\u5E38\uFF0C\u68C0\u67E5\u591A\u5206\u8FA8\u7387\u9002\u914D\u3002" },
      fuzz_deadzone: { level: "low", reason: "\u5B58\u5728\u8FDE\u7EED\u70B9\u51FB\u65E0\u753B\u9762\u54CD\u5E94\u7684\u533A\u57DF\uFF0C\u53EF\u80FD\u662F\u53EF\u70B9\u533A\u57DF\u8FC7\u5C0F\u6216\u88AB\u906E\u6321\u3002" },
      fuzz_action_failed: { level: "medium", reason: "\u6A21\u7CCA\u6D4B\u8BD5\u7684\u67D0\u6B21\u8F93\u5165\u6CE8\u5165\u5931\u8D25\uFF0C\u68C0\u67E5\u8F93\u5165\u94FE\u8DEF\u6216\u9875\u9762\u72B6\u6001\u3002" },
      screenshot_failed: { level: "low", reason: "\u622A\u56FE\u5931\u8D25\uFF0C\u4F1A\u524A\u5F31\u753B\u9762\u7EA7\u5F02\u5E38\u68C0\u6D4B\u80FD\u529B\u3002" }
    };
    function analyzeRun({ anomalies = [], coverage = null, perf = null, baseline = null, thresholds = {} } = {}) {
      const hypotheses = [];
      const byKind = /* @__PURE__ */ new Map();
      for (const a of anomalies) {
        if (!byKind.has(a.kind)) byKind.set(a.kind, []);
        byKind.get(a.kind).push(a);
      }
      for (const [kind, list] of byKind) {
        const rule = KIND_RULES[kind] || { level: "low", reason: "\u672A\u77E5\u5F02\u5E38\u7C7B\u578B\uFF0C\u8BF7\u7ED3\u5408\u5806\u6808\u4EBA\u5DE5\u786E\u8BA4\u3002" };
        const locs = list.map((a) => a.codeLocation).filter(Boolean).slice(0, 5).map((l) => `${l.file}:${l.line}:${l.column}`);
        hypotheses.push({
          kind,
          count: list.length,
          level: rule.level,
          confidence: locs.length ? 0.8 : 0.5,
          reason: rule.reason,
          locations: [...new Set(locs)]
        });
      }
      hypotheses.sort((a, b) => (b.level === "high") - (a.level === "high") || b.count - a.count);
      const coverageGaps = [];
      if (coverage && Array.isArray(coverage.uncoveredFunctions)) {
        for (const u of coverage.uncoveredFunctions.slice(0, 10)) {
          coverageGaps.push({ file: u.file, line: u.line, name: u.name });
        }
      }
      const clusters = clusterAnomalies(anomalies);
      let perfRegression = null;
      try {
        perfRegression = comparePerf(perf, baseline, thresholds);
      } catch (e) {
        perfRegression = { comparable: false, regressions: [], note: e.message };
      }
      return {
        generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        hypotheses,
        clusters,
        coverageGaps,
        perf: perf || null,
        perfRegression,
        // 官方大盘评测口径（微信云测）对齐的达标判定：数据缺项时给 null 不判定
        standards: assessStandards(perf)
      };
    }
    function assessStandards(perf) {
      if (!perf) return null;
      const out = {
        source: "\u5FAE\u4FE1\u4E91\u6D4B\u5927\u76D8\u8BC4\u6D4B\u6807\u51C6\uFF08\u5BF9\u9F50\uFF09",
        criteria: []
      };
      if (typeof perf.fpsAvg === "number") {
        out.criteria.push({ name: "\u5E73\u5747\u5E27\u7387", value: perf.fpsAvg, unit: "fps", pass: perf.fpsAvg >= 30, threshold: ">= 30" });
      }
      const heapGrowth = typeof perf.heapUsedMaxMB === "number" && typeof perf.heapUsedAvgMB === "number" && perf.heapUsedAvgMB > 0 ? Math.round((perf.heapUsedMaxMB - perf.heapUsedAvgMB) / perf.heapUsedAvgMB * 1e3) / 10 : null;
      if (heapGrowth != null) {
        out.criteria.push({ name: "\u5806\u5185\u5B58\u5CF0\u503C\u589E\u5E45", value: heapGrowth, unit: "%", pass: heapGrowth <= 30, threshold: "<= 30" });
      }
      if (typeof perf.coldStartMs === "number") {
        out.criteria.push({ name: "\u51B7\u542F\u52A8\u9996\u5E27", value: perf.coldStartMs, unit: "ms", pass: perf.coldStartMs <= 5e3, threshold: "<= 5000" });
      }
      if (!out.criteria.length) return null;
      out.allPass = out.criteria.every((c) => c.pass);
      return out;
    }
    function fileToDataUri(file) {
      try {
        if (!file || !fs.existsSync(file)) return null;
        const ext = path.extname(file).slice(1).toLowerCase() || "png";
        const mime = ext === "jpg" ? "jpeg" : ext;
        return `data:image/${mime};base64,${fs.readFileSync(file).toString("base64")}`;
      } catch (e) {
        return null;
      }
    }
    function renderCoverage(coverage) {
      if (!coverage || !coverage.totals || !coverage.files || !coverage.files.length) {
        return '<p class="muted">\u672A\u91C7\u96C6\u8986\u76D6\u7387\u3002</p>';
      }
      const t = coverage.totals;
      const rows = coverage.files.slice().sort((a, b) => b.totalFunctions - a.totalFunctions).slice(0, 20).map(
        (f) => `<tr>
        <td class="mono">${esc(f.file)}</td>
        <td>${f.coveredFunctions}/${f.totalFunctions}</td>
        <td>${f.functionPct}%</td>
        <td>${f.coveredLines}/${f.executableLines}</td>
        <td><span class="bar"><i style="width:${Math.min(100, f.linePct)}%"></i></span>${f.linePct}%</td>
        <td>${f.coveredBranches}/${f.totalBranches}</td>
        <td><span class="bar"><i style="width:${Math.min(100, f.branchPct)}%"></i></span>${f.branchPct}%</td>
      </tr>`
      ).join("");
      const gaps = (coverage.uncoveredFunctions || []).slice(0, 15).map(
        (u) => `<tr>
        <td class="mono">${esc(u.file)}</td>
        <td class="mono">${u.line}</td>
        <td>${esc(u.name)}</td>
      </tr>`
      ).join("");
      const branches = (coverage.partialBranches || []).slice(0, 15).map(
        (b) => `<tr>
        <td class="mono">${esc(b.file)}</td>
        <td class="mono">${b.line}:${b.column}</td>
        <td>${b.status === "untaken" ? "\u672A\u8D70\u8FC7" : "\u90E8\u5206\u8D70\u8FC7"}</td>
        <td class="mono">${b.count}/${b.parentCount == null ? "-" : b.parentCount}</td>
        <td>${esc(b.fn)}</td>
      </tr>`
      ).join("");
      return `
    <div class="kpis small">
      <div class="kpi"><b>${t.functionPct}%</b><span>\u51FD\u6570\u8986\u76D6</span></div>
      <div class="kpi"><b>${t.coveredFunctions}/${t.totalFunctions}</b><span>\u5DF2\u8986\u76D6\u51FD\u6570</span></div>
      <div class="kpi"><b>${t.linePct}%</b><span>\u884C\u8986\u76D6</span></div>
      <div class="kpi"><b>${t.branchPct}%</b><span>\u5206\u652F\u8986\u76D6</span></div>
      <div class="kpi"><b>${coverage.scripts}</b><span>\u811A\u672C\u6570</span></div>
    </div>
    <h3>\u6309\u6587\u4EF6</h3>
    <table><thead><tr><th>\u6587\u4EF6</th><th>\u51FD\u6570</th><th>\u51FD\u6570\u8986\u76D6</th><th>\u884C</th><th>\u884C\u8986\u76D6</th><th>\u5206\u652F</th><th>\u5206\u652F\u8986\u76D6</th></tr></thead><tbody>${rows}</tbody></table>
    ${branches ? `<h3>\u672A\u5B8C\u6574\u8D70\u8FC7\u7684\u5206\u652F</h3><table><thead><tr><th>\u6587\u4EF6</th><th>\u884C\u5217</th><th>\u72B6\u6001</th><th>\u6B21\u6570/\u7236\u533A\u95F4</th><th>\u6240\u5728\u51FD\u6570</th></tr></thead><tbody>${branches}</tbody></table>` : ""}
    ${gaps ? `<h3>\u672A\u8986\u76D6\u51FD\u6570\uFF08\u5EFA\u8BAE\u8865\u6D4B\uFF09</h3><table><thead><tr><th>\u6587\u4EF6</th><th>\u884C</th><th>\u51FD\u6570</th></tr></thead><tbody>${gaps}</tbody></table>` : ""}
  `;
    }
    function renderSnippet(snippet) {
      if (!snippet || !snippet.lines) return "";
      const lines = snippet.lines.map(
        (l) => `<div class="code-line ${l.hit ? "hit" : ""}"><span class="ln">${l.n}</span><span class="cd">${esc(l.text)}</span></div>`
      ).join("");
      return `<pre class="snippet">${lines}</pre>`;
    }
    function renderAnomalies(anomalies, embedImages) {
      if (!anomalies || !anomalies.length) return '<p class="muted">\u672C\u8F6E\u672A\u68C0\u6D4B\u5230\u5F02\u5E38\u3002</p>';
      return anomalies.map((a) => {
        const loc = a.codeLocation;
        const locText = loc ? `${loc.file}:${loc.line}:${loc.column}` : a.url ? `${a.url}:${a.line}:${a.column}` : "\u672A\u5B9A\u4F4D";
        const frames = (a.frames || []).slice(0, 8).map((f) => `<li><span class="mono">${esc(f.file)}:${f.line}:${f.column}</span>${f.functionName ? " \xB7 " + esc(f.functionName) : ""}</li>`).join("");
        let shot = "";
        if (a.screenshot) {
          const uri = embedImages ? fileToDataUri(a.screenshot) : null;
          shot = uri ? `<div class="shot"><img src="${uri}" alt="\u5F02\u5E38\u622A\u56FE"/></div>` : `<p class="muted">\u622A\u56FE\uFF1A${esc(a.screenshot)}</p>`;
        }
        return `<article class="anomaly">
        <header><span class="badge ${esc(a.kind)}">${esc(a.kind)}</span><span class="time">${fmtTime(a.at || a.t)}</span></header>
        <p class="msg">${esc(a.message || a.brief || "")}</p>
        <p class="loc">\u5B9A\u4F4D\uFF1A<span class="mono">${esc(locText)}</span></p>
        ${renderSnippet(a.snippet)}
        ${frames ? `<details><summary>\u8C03\u7528\u6808</summary><ul class="frames">${frames}</ul></details>` : ""}
        ${a.stack ? `<details><summary>\u539F\u59CB\u5806\u6808</summary><pre class="stack">${esc(a.stack)}</pre></details>` : ""}
        ${shot}
      </article>`;
      }).join("");
    }
    function renderTimeline(trace, run) {
      const items = [];
      if (run && run.at) items.push({ t: run.at, text: `\u8FD0\u884C\u5F00\u59CB\uFF08${run.mode || "autoplay"}\uFF09` });
      for (const e of trace || []) {
        if (e.count > 1) {
          items.push({ t: e.firstAt, text: `${e.kind} \xD7${e.count}\uFF1A${(e.message || "").slice(0, 120)}` });
        } else {
          items.push({ t: e.at, text: `${e.kind}\uFF1A${(e.message || "").slice(0, 120)}` });
        }
      }
      if (!items.length) return '<p class="muted">\u6682\u65E0\u4E8B\u4EF6\u3002</p>';
      return `<ul class="timeline">${items.map((i) => `<li><span class="t">${fmtTime(i.t)}</span><span>${esc(i.text)}</span></li>`).join("")}</ul>`;
    }
    function renderAnalysis(analysis) {
      if (!analysis) return "";
      const text = typeof analysis === "string" ? analysis : JSON.stringify(analysis, null, 2);
      return `<section><h2>AI \u5F52\u56E0\u4E0E\u5EFA\u8BAE</h2><div class="analysis">${esc(text).replace(/\n/g, "<br/>")}</div></section>`;
    }
    function renderHypotheses(analysis) {
      if (!analysis || !analysis.hypotheses) return "";
      const rows = analysis.hypotheses.map(
        (h) => `<tr>
        <td><span class="badge ${esc(h.kind)}">${esc(h.kind)}</span></td>
        <td>${h.count}</td>
        <td>${h.level}</td>
        <td>${Math.round(h.confidence * 100)}%</td>
        <td>${esc(h.reason)}<div class="mono locs">${h.locations.map(esc).join("<br/>") || "-"}</div></td>
      </tr>`
      ).join("");
      const gaps = (analysis.coverageGaps || []).map((g) => `<li><span class="mono">${esc(g.file)}:${g.line}</span> \xB7 ${esc(g.name)}</li>`).join("");
      return `<section><h2>\u81EA\u52A8\u5224\u5F02\u5E38</h2>
    <table><thead><tr><th>\u7C7B\u578B</th><th>\u6B21\u6570</th><th>\u7EA7\u522B</th><th>\u7F6E\u4FE1\u5EA6</th><th>\u5224\u65AD\u4F9D\u636E / \u4EE3\u7801\u5B9A\u4F4D</th></tr></thead><tbody>${rows}</tbody></table>
    ${gaps ? `<h3>\u8986\u76D6\u76F2\u533A</h3><ul class="gaps">${gaps}</ul>` : ""}
  </section>`;
    }
    function renderClusters(analysis) {
      const clusters = analysis && analysis.clusters || [];
      if (!clusters.length) return "";
      const rows = clusters.map((c) => {
        const loc = c.location ? `${c.location.file}:${c.location.line}` : "\u672A\u5B9A\u4F4D";
        const fixes = (c.suggestions || []).map((s) => `<li><b>${esc(s.title)}</b>\uFF1A${esc(s.detail)}</li>`).join("");
        return `<tr>
        <td><span class="badge ${esc(c.kind)}">${esc(c.kind)}</span><div class="mono locs">${esc(c.id)}</div></td>
        <td>${c.count}</td>
        <td>${esc(c.level)}</td>
        <td class="mono">${esc(loc)}</td>
        <td>${esc((c.messages || [])[0] || "")}${fixes ? `<ul class="fixes">${fixes}</ul>` : ""}</td>
      </tr>`;
      }).join("");
      return `<section><h2>\u5F02\u5E38\u805A\u7C7B\u4E0E\u4FEE\u590D\u5EFA\u8BAE</h2>
    <p class="muted">\u540C\u4E00\u7C7B\u578B\u3001\u540C\u4E00\u4EE3\u7801\u4F4D\u7F6E\u3001\u6D88\u606F\u76F8\u8FD1\u7684\u5F02\u5E38\u5DF2\u5408\u5E76\uFF0C\u907F\u514D\u91CD\u590D\u566A\u97F3\u3002</p>
    <table><thead><tr><th>\u805A\u7C7B</th><th>\u6B21\u6570</th><th>\u7EA7\u522B</th><th>\u4EE3\u7801\u5B9A\u4F4D</th><th>\u6D88\u606F / \u4FEE\u590D\u5EFA\u8BAE</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
    }
    function renderPerf(perf, regression) {
      if (!perf) return '<p class="muted">\u672A\u91C7\u96C6\u6027\u80FD\u6570\u636E\u3002</p>';
      const kpis = [
        [perf.fpsAvg, "\u5E73\u5747 FPS"],
        [perf.fpsMin, "\u6700\u4F4E FPS"],
        [perf.fpsP5, "FPS P5"],
        [perf.heapUsedAvgMB, "\u5806\u5185\u5B58\u5747\u503C MB"],
        [perf.heapUsedMaxMB, "\u5806\u5185\u5B58\u5CF0\u503C MB"],
        [perf.fpsSamples, "FPS \u91C7\u6837"]
      ].map(([k, v]) => `<div class="kpi"><b>${k == null ? "-" : esc(k)}</b><span>${esc(v)}</span></div>`).join("");
      const regs = regression && regression.regressions || [];
      const regList = regs.length ? `<h3>\u6027\u80FD\u56DE\u9000</h3><ul class="regressions">${regs.map((r) => `<li><span class="badge danger">${esc(r.metric)}</span> ${esc(r.message)}</li>`).join("")}</ul>` : `<p class="muted">${esc(regression && regression.note || "\u672A\u53D1\u73B0\u6027\u80FD\u56DE\u9000\u3002")}</p>`;
      return `<div class="kpis small">${kpis}</div>${regList}`;
    }
    function renderVisual(visual, embedImages) {
      if (!visual || !visual.length) return '<p class="muted">\u672A\u6267\u884C\u89C6\u89C9\u5224\u5B9A\u3002</p>';
      return visual.map((v) => {
        const region = v.region ? `\u533A\u57DF (${v.region.x},${v.region.y}) ${v.region.width}\xD7${v.region.height}` : "\u672A\u7ED9\u51FA\u533A\u57DF";
        const uri = embedImages && v.screenshot ? fileToDataUri(v.screenshot) : null;
        return `<article class="anomaly">
        <header><span class="badge ${v.severity === "error" ? "onError" : "consoleError"}">${esc(v.severity || "warn")}</span><span class="time">${esc(v.source || "")}</span></header>
        <p class="msg">${esc(v.title)}</p>
        <p class="loc">${esc(v.detail || "")}</p>
        <p class="mono">${esc(region)}</p>
        ${uri ? `<div class="shot"><img src="${uri}" alt="\u89C6\u89C9\u5224\u5B9A\u622A\u56FE"/></div>` : ""}
      </article>`;
      }).join("");
    }
    function renderNetwork(net) {
      if (!net) return '<p class="muted">\u672A\u91C7\u96C6\u7F51\u7EDC\u6570\u636E\u3002</p>';
      const kpis = [
        [net.total, "\u8BF7\u6C42\u603B\u6570"],
        [net.failed, "\u5931\u8D25\u8BF7\u6C42"],
        [net.throttle ? `${net.throttle.latencyMs}ms` : "-", "\u6A21\u62DF\u5EF6\u8FDF"],
        [net.throttle && net.throttle.offline ? "\u79BB\u7EBF" : net.throttle ? "\u9650\u901F" : "\u6B63\u5E38", "\u7F51\u7EDC\u6A21\u5F0F"]
      ].map(([k, v]) => `<div class="kpi ${v === "\u5931\u8D25\u8BF7\u6C42" && k > 0 ? "danger" : ""}"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("");
      const failures = (net.failures || []).slice(0, 30).map(
        (f) => `<tr>
        <td><span class="badge ${esc(f.kind)}">${esc(f.kind)}</span></td>
        <td class="mono">${esc(f.url)}</td>
        <td>${f.status == null ? "-" : esc(f.status)}</td>
        <td>${esc(f.error || "")}</td>
        <td>${f.dur == null ? "-" : esc(f.dur) + "ms"}</td>
      </tr>`
      ).join("");
      return `<div class="kpis small">${kpis}</div>
    ${failures ? `<h3>\u5931\u8D25\u8BF7\u6C42</h3><table><thead><tr><th>\u7C7B\u578B</th><th>URL</th><th>\u72B6\u6001</th><th>\u9519\u8BEF</th><th>\u8017\u65F6</th></tr></thead><tbody>${failures}</tbody></table>` : '<p class="muted">\u672A\u53D1\u73B0\u5931\u8D25\u8BF7\u6C42\u3002</p>'}`;
    }
    function renderFuzz(fuzz) {
      if (!fuzz) return '<p class="muted">\u672A\u6267\u884C\u8F93\u5165\u9C81\u68D2\u6027\u6D4B\u8BD5\u3002</p>';
      const byType = Object.entries(fuzz.byType || {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join("");
      const dead = (fuzz.deadZones || []).slice(0, 20).map((d) => `<tr><td>${esc(d.type)}</td><td class="mono">${d.x},${d.y}</td><td>${d.samples}</td></tr>`).join("");
      const kpis = [
        [fuzz.actions, "\u8F93\u5165\u6B21\u6570"],
        [fuzz.seed, "\u968F\u673A\u79CD\u5B50"],
        [(fuzz.deadZones || []).length, "\u7591\u4F3C\u6B7B\u533A"],
        [fuzz.anomalyCount, "\u5F02\u5E38"]
      ].map(([k, v]) => `<div class="kpi"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("");
      return `<div class="kpis small">${kpis}</div>
    <table><thead><tr><th>\u8F93\u5165\u7C7B\u578B</th><th>\u6B21\u6570</th></tr></thead><tbody>${byType || '<tr><td colspan="2" class="muted">\u65E0</td></tr>'}</tbody></table>
    ${dead ? `<h3>\u7591\u4F3C\u70B9\u51FB\u6B7B\u533A\uFF08\u753B\u9762\u65E0\u53D8\u5316\uFF09</h3><table><thead><tr><th>\u7C7B\u578B</th><th>\u5750\u6807</th><th>\u91CD\u590D</th></tr></thead><tbody>${dead}</tbody></table>` : ""}`;
    }
    function renderStability(st) {
      if (!st) return '<p class="muted">\u672A\u6267\u884C\u957F\u7A33\u6D4B\u8BD5\u3002</p>';
      const kpis = [
        [st.fpsAvg, "\u5E73\u5747 FPS"],
        [st.fpsMin, "\u6700\u4F4E FPS"],
        [st.heapFirstMB, "\u8D77\u59CB\u5806 MB"],
        [st.heapLastMB, "\u7ED3\u675F\u5806 MB"],
        [st.heapGrowthPct == null ? "-" : st.heapGrowthPct + "%", "\u5806\u589E\u957F"],
        [st.restarts, "\u91CD\u542F\u6B21\u6570"]
      ].map(([k, v]) => `<div class="kpi${st.leakSuspected && v === "\u5806\u589E\u957F" ? " danger" : ""}"><b>${esc(k == null ? "-" : k)}</b><span>${esc(v)}</span></div>`).join("");
      const byKind = Object.entries(st.errors && st.errors.byKind ? st.errors.byKind : {}).map(([k, v]) => `<tr><td><span class="badge ${esc(k)}">${esc(k)}</span></td><td>${v}</td></tr>`).join("");
      return `<div class="kpis small">${kpis}</div>
    ${st.leakSuspected ? `<p class="danger-text">\u5806\u5185\u5B58\u589E\u957F\u8D85\u8FC7\u9608\u503C\uFF0C\u7591\u4F3C\u5185\u5B58\u6CC4\u6F0F\u3002</p>` : '<p class="muted">\u672A\u53D1\u73B0\u660E\u663E\u5185\u5B58\u589E\u957F\u3002</p>'}
    ${byKind ? `<h3>\u9519\u8BEF\u7D2F\u79EF</h3><table><thead><tr><th>\u7C7B\u578B</th><th>\u6B21\u6570</th></tr></thead><tbody>${byKind}</tbody></table>` : ""}`;
    }
    function renderLifecycle(list) {
      if (!list || !list.length) return '<p class="muted">\u672A\u6267\u884C\u751F\u547D\u5468\u671F\u6D4B\u8BD5\u3002</p>';
      const rows = list.map((r) => {
        const h = r.health || {};
        return `<tr>
        <td>${esc(r.event)}</td>
        <td>${r.called == null ? "-" : r.called}</td>
        <td>${h.readable ? "\u53EF\u8BFB" : '<span class="danger-text">\u4E0D\u53EF\u8BFB</span>'}</td>
        <td>${h.frameAdvanced == null ? "-" : h.frameAdvanced ? "\u63A8\u8FDB" : "\u505C\u6EDE"}</td>
        <td>${h.blackScreen ? '<span class="danger-text">\u9ED1\u5C4F</span>' : "\u6B63\u5E38"}</td>
        <td>${(r.errors || []).length}</td>
      </tr>`;
      }).join("");
      return `<table><thead><tr><th>\u4E8B\u4EF6</th><th>\u56DE\u8C03\u6570</th><th>\u72B6\u6001</th><th>\u5E27</th><th>\u753B\u9762</th><th>\u56DE\u8C03\u5F02\u5E38</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    function renderInvariants(run) {
      const items = Array.isArray(run.invariants) ? run.invariants : [];
      const violations = (run.anomalies || []).filter((a) => a.kind === "invariant_violation");
      if (!items.length && !violations.length) return "";
      const invRows = items.map(
        (i) => `<tr><td>${esc(i.name)}</td><td class="mono">${esc(i.expr)}</td><td>${esc(i.severity || "high")}</td></tr>`
      ).join("");
      const vioRows = violations.map((v) => `<tr><td>${esc((v.brief || v.message || "").slice(0, 160))}</td><td class="mono">${esc(v.expr || "")}</td></tr>`).join("");
      return `${invRows ? `<table><thead><tr><th>\u4E0D\u53D8\u91CF</th><th>\u8868\u8FBE\u5F0F</th><th>\u7EA7\u522B</th></tr></thead><tbody>${invRows}</tbody></table>` : ""}
    ${vioRows ? `<h3>\u8FDD\u53CD\u8BB0\u5F55</h3><table><thead><tr><th>\u8BF4\u660E</th><th>\u8868\u8FBE\u5F0F</th></tr></thead><tbody>${vioRows}</tbody></table>` : '<p class="muted">\u672A\u53D1\u73B0\u4E0D\u53D8\u91CF\u8FDD\u53CD\u3002</p>'}`;
    }
    function renderStateGraph(graph) {
      if (!graph) return "";
      const rows = (graph.topTransitions || []).slice(0, 30).map(
        (e) => `<tr>
        <td class="mono">${esc(String(e.from).slice(0, 80))}</td>
        <td class="mono">${esc(String(e.to).slice(0, 80))}</td>
        <td>${e.count}</td>
        <td class="mono">${esc(Object.keys(e.actions || {}).join(", "))}</td>
      </tr>`
      ).join("");
      return `<div class="kpis small">
      <div class="kpi"><b>${graph.nodeCount}</b><span>\u72B6\u6001\u8282\u70B9</span></div>
      <div class="kpi"><b>${graph.edgeCount}</b><span>\u8F6C\u79FB\u8FB9</span></div>
      <div class="kpi"><b>${(graph.deadEnds || []).length}</b><span>\u65E0\u51FA\u8FB9\u72B6\u6001</span></div>
    </div>
    ${rows ? `<table><thead><tr><th>\u4ECE</th><th>\u5230</th><th>\u6B21\u6570</th><th>\u52A8\u4F5C</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">\u672A\u5F62\u6210\u72B6\u6001\u8F6C\u79FB\u3002</p>'}`;
    }
    function renderPreflight(pre) {
      if (!pre) return "";
      const kpis = [
        [pre.sdkVersion || "-", "\u57FA\u7840\u5E93\u7248\u672C"],
        [pre.platform || "-", "\u5E73\u53F0"],
        [pre.firstFrameMs == null ? "-" : pre.firstFrameMs + "ms", "\u9996\u5E27\u8017\u65F6"],
        [pre.firstPaintMs == null ? "-" : pre.firstPaintMs + "ms", "\u9996\u5C4F\u53D8\u5316"],
        [pre.apis && pre.apis.missing ? pre.apis.missing.length : 0, "\u7F3A\u5931 API"]
      ].map(([k, v]) => `<div class="kpi"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("");
      const missing = pre.apis && pre.apis.missing || [];
      const win = pre.windowInfo;
      return `<div class="kpis small">${kpis}</div>
    ${missing.length ? `<p class="danger-text">\u7F3A\u5C11\u5FC5\u9700 API\uFF1A<span class="mono">${esc(missing.join(", "))}</span></p>` : '<p class="muted">\u5FC5\u9700 wx API \u5168\u90E8\u53EF\u7528\u3002</p>'}
    ${win ? `<p class="mono">windowInfo: ${esc(JSON.stringify(win))}</p>` : ""}`;
    }
    function renderCheckpoints(list) {
      if (!list || !list.length) return "";
      const rows = list.map(
        (c) => `<tr>
        <td>${esc(c.name)}</td>
        <td>${c.passed ? "\u4E00\u81F4" : '<span class="danger-text">\u4E0D\u4E00\u81F4</span>'}</td>
        <td>${c.diffRatio == null ? "-" : c.diffRatio}</td>
        <td class="mono">${esc(c.diffFile || "-")}</td>
      </tr>`
      ).join("");
      return `<table><thead><tr><th>\u68C0\u67E5\u70B9</th><th>\u7ED3\u679C</th><th>\u5DEE\u5F02\u6BD4\u4F8B</th><th>\u5DEE\u5F02\u56FE</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    function buildHtml(opts = {}) {
      const title = opts.title || "\u5FAE\u4FE1\u5C0F\u6E38\u620F\u81EA\u52A8\u5316\u6D4B\u8BD5\u62A5\u544A";
      const run = opts.run || {};
      const trace = opts.trace || (run.trace || []);
      const anomalies = opts.anomalies || run.anomalies || [];
      const coverage = opts.coverage || run.coverage || null;
      const analysis = opts.analysis || null;
      const visual = opts.visual || run.visual || [];
      const embedImages = opts.embedImages !== false;
      const perf = run.performance || {};
      const perfRegression = analysis && analysis.perfRegression || null;
      const dur = run.durationMs ? (run.durationMs / 1e3).toFixed(1) + "s" : "-";
      const kpis = [
        { k: dur, v: "\u65F6\u957F" },
        { k: run.actions !== void 0 ? run.actions : run.taps || 0, v: run.actions !== void 0 ? "\u63A2\u7D22\u52A8\u4F5C" : "\u64CD\u4F5C\u6B21\u6570" },
        { k: run.games !== void 0 ? run.games : run.uniqueStates !== void 0 ? run.uniqueStates : "-", v: run.games !== void 0 ? "\u5C40\u6570" : "\u72EC\u7279\u72B6\u6001" },
        { k: anomalies.length, v: "\u5F02\u5E38", danger: anomalies.length > 0 },
        { k: coverage && coverage.totals ? coverage.totals.linePct + "%" : "-", v: "\u884C\u8986\u76D6" },
        { k: perf.fpsAvg != null ? perf.fpsAvg : "-", v: "\u5E73\u5747 FPS" },
        { k: perf.heapUsedAvgMB != null ? perf.heapUsedAvgMB + "MB" : "-", v: "\u5806\u5185\u5B58\u5747\u503C" }
      ].map(
        (x) => `<div class="kpi ${x.danger ? "danger" : ""}"><b>${esc(x.k)}</b><span>${esc(x.v)}</span></div>`
      ).join("");
      return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1c2128; --muted:#6b7280; --line:#e5e7eb; --brand:#2f6fed; --danger:#d93025; --warn:#b45309; --ok:#15803d; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 32px 20px 64px; }
  header.top { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; border-bottom:2px solid var(--ink); padding-bottom:14px; margin-bottom:22px; }
  header.top h1 { font-size: 24px; margin:0; letter-spacing:.2px; }
  header.top .meta { color:var(--muted); font-size:12px; text-align:right; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:12px; margin:18px 0 24px; }
  .kpis.small { margin:12px 0 16px; }
  .kpi { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; display:flex; flex-direction:column; gap:4px; }
  .kpi b { font-size:22px; font-weight:700; }
  .kpi span { color:var(--muted); font-size:12px; }
  .kpi.danger b { color:var(--danger); }
  section { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px 22px; margin:18px 0; }
  h2 { font-size:17px; margin:0 0 14px; }
  h3 { font-size:14px; margin:18px 0 8px; color:var(--muted); font-weight:600; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; background:#fafbfc; }
  .mono { font-family: ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; }
  .muted { color:var(--muted); }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; background:#eef2ff; color:#3730a3; font-size:12px; font-weight:600; }
  .badge.black_screen, .badge.white_screen, .badge.frame_frozen, .badge.screen_frozen, .badge.onError, .badge.jsException, .badge.unhandledRejection, .badge.state_unavailable, .badge.touch_not_received, .badge.fatal, .badge.invariant_violation, .badge.lifecycle_issue, .badge.preflight_missing_api, .badge.emulate_layout_issue { background:#fee2e2; color:#991b1b; }
  .badge.consoleError, .badge.networkError, .badge.networkFail, .badge.socketError, .badge.memoryWarning, .badge.score_regression, .badge.restart_failed, .badge.visual_issue, .badge.resourceError, .badge.audioError, .badge.storageError, .badge.adError, .badge.loginError, .badge.soak_heap_growth, .badge.soak_low_fps, .badge.preflight_slow_start, .badge.checkpoint_mismatch, .badge.fuzz_action_failed { background:#fef3c7; color:#92400e; }
  .danger-text { color:var(--danger); font-weight:600; }
  .badge.danger { background:#fee2e2; color:#991b1b; }
  .fixes { margin:6px 0 0; padding-left:18px; }
  .fixes li { margin:3px 0; }
  .regressions { margin:6px 0; padding-left:18px; }
  .regressions li { margin:4px 0; }
  .anomaly { border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:12px 0; background:#fff; }
  .anomaly header { display:flex; justify-content:space-between; align-items:center; gap:12px; }
  .anomaly .time { color:var(--muted); font-size:12px; }
  .anomaly .msg { margin:10px 0 6px; font-weight:500; }
  .anomaly .loc { margin:0 0 8px; font-size:13px; }
  pre.snippet { background:#0f172a; color:#e2e8f0; border-radius:8px; padding:12px 14px; overflow:auto; font-size:12px; line-height:1.55; margin:8px 0; }
  .code-line { display:flex; gap:12px; }
  .code-line .ln { color:#64748b; min-width:34px; text-align:right; user-select:none; }
  .code-line.hit { background:#1e3a8a; border-radius:4px; }
  .code-line.hit .cd { color:#fef08a; }
  pre.stack { background:#f8fafc; border:1px solid var(--line); border-radius:8px; padding:10px 12px; overflow:auto; font-size:12px; white-space:pre-wrap; }
  ul.frames { margin:6px 0 10px; padding-left:18px; }
  .shot img { max-width:100%; border:1px solid var(--line); border-radius:8px; margin-top:8px; }
  .timeline { list-style:none; margin:0; padding:0; }
  .timeline li { display:flex; gap:14px; padding:7px 0; border-bottom:1px dashed var(--line); }
  .timeline .t { color:var(--muted); font-size:12px; white-space:nowrap; min-width:140px; }
  .bar { display:inline-block; width:110px; height:7px; background:#eef1f5; border-radius:99px; overflow:hidden; margin-right:8px; vertical-align:middle; }
  .bar i { display:block; height:100%; background:var(--brand); }
  .analysis { white-space:normal; line-height:1.75; }
  .locs { color:var(--muted); margin-top:4px; }
  .gaps { margin:6px 0; padding-left:18px; }
  footer { color:var(--muted); font-size:12px; text-align:center; margin-top:28px; }
  details summary { cursor:pointer; color:var(--brand); font-size:13px; margin:4px 0; }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div><h1>${esc(title)}</h1><div class="muted">\u76EE\u6807\uFF1A${esc(run.target || "-")}</div></div>
    <div class="meta">\u751F\u6210\u65F6\u95F4 ${esc(fmtTime((/* @__PURE__ */ new Date()).toISOString()))}<br/>\u6A21\u5F0F ${esc(run.mode || "autoplay")}</div>
  </header>
  <div class="kpis">${kpis}</div>
  ${run.preflight ? `<section><h2>\u4E0A\u7EBF\u524D\u81EA\u68C0</h2>${renderPreflight(run.preflight)}</section>` : ""}
  ${run.network ? `<section><h2>\u7F51\u7EDC\u76D1\u6D4B</h2>${renderNetwork(run.network)}</section>` : ""}
  ${run.fuzz ? `<section><h2>\u8F93\u5165\u9C81\u68D2\u6027</h2>${renderFuzz(run.fuzz)}</section>` : ""}
  ${run.stability ? `<section><h2>\u957F\u7A33\u4E0E\u5185\u5B58</h2>${renderStability(run.stability)}</section>` : ""}
  ${run.lifecycle ? `<section><h2>\u751F\u547D\u5468\u671F</h2>${renderLifecycle(run.lifecycle)}</section>` : ""}
  ${renderInvariants(run) ? `<section><h2>\u4E1A\u52A1\u4E0D\u53D8\u91CF</h2>${renderInvariants(run)}</section>` : ""}
  ${run.stateGraph ? `<section><h2>\u72B6\u6001\u8F6C\u79FB\u56FE</h2>${renderStateGraph(run.stateGraph)}</section>` : ""}
  ${run.checkpoints && run.checkpoints.length ? `<section><h2>\u89C6\u89C9\u68C0\u67E5\u70B9</h2>${renderCheckpoints(run.checkpoints)}</section>` : ""}
  ${renderAnalysis(opts.analysisText || run.aiAnalysis)}
  ${renderHypotheses(analysis)}
  ${renderClusters(analysis)}
  <section><h2>\u6027\u80FD\u4E0E\u57FA\u7EBF</h2>${renderPerf(perf, perfRegression)}</section>
  <section><h2>\u89C6\u89C9\u5224\u5B9A</h2>${renderVisual(visual, embedImages)}</section>
  <section><h2>\u5F02\u5E38\u8BE6\u60C5</h2>${renderAnomalies(anomalies, embedImages)}</section>
  <section><h2>\u8986\u76D6\u7387</h2>${renderCoverage(coverage)}</section>
  <section><h2>\u4E8B\u4EF6\u65F6\u95F4\u7EBF</h2>${renderTimeline(trace, run)}</section>
  <section><h2>\u590D\u73B0</h2>
    <p class="mono">${esc(run.reproduce || "wxgame_attach \u2192 wxgame_autoplay / wxgame_explore")}</p>
    ${run.actionsFile ? `<p class="mono">\u52A8\u4F5C\u5E8F\u5217\uFF1A${esc(run.actionsFile)}</p><p class="mono">\u56DE\u653E\uFF1Awxgame_replay {file:"${esc(path.basename(run.actionsFile))}"}</p>` : ""}
    ${run.jsonl ? `<p class="mono">\u4E8B\u4EF6\u65E5\u5FD7\uFF1A${esc(run.jsonl)}</p>` : ""}
  </section>
  <footer>wechat-minigame-autotest \xB7 \u5355\u6587\u4EF6\u62A5\u544A</footer>
</div>
</body>
</html>`;
    }
    function buildJunit(opts = {}) {
      const run = opts.run || {};
      const anomalies = opts.anomalies || run.anomalies || [];
      const coverage = opts.coverage || run.coverage || null;
      const suiteName = opts.suiteName || "wechat-minigame-autotest";
      const time = run.durationMs ? (run.durationMs / 1e3).toFixed(3) : "0";
      const cases = anomalies.map((a) => {
        const loc = a.codeLocation || {};
        const name = `${a.kind}${loc.file ? ` @ ${loc.file}:${loc.line}` : ""}`;
        const body = [a.message || "", a.stack || "", a.snippet ? a.snippet.lines.map((l) => `${l.n}: ${l.text}`).join("\n") : ""].filter(Boolean).join("\n\n");
        return `<testcase classname="wxgame.anomaly" name="${xmlEsc(name)}" time="0"><failure message="${xmlEsc((a.message || a.kind || "").slice(0, 300))}">${xmlEsc(body)}</failure></testcase>`;
      }).join("\n    ");
      const perfRegs = opts.analysis && opts.analysis.perfRegression && opts.analysis.perfRegression.regressions || [];
      const perfCases = perfRegs.map(
        (r) => `<testcase classname="wxgame.perf" name="${xmlEsc(r.metric)}" time="0"><failure message="${xmlEsc(r.message)}">${xmlEsc(
          JSON.stringify({ baseline: r.baseline, current: r.current, deltaPct: r.deltaPct })
        )}</failure></testcase>`
      ).join("\n    ");
      const total = anomalies.length + perfRegs.length;
      const passCase = total ? "" : `<testcase classname="wxgame.run" name="no-anomaly" time="${time}"/>`;
      const covProps = coverage && coverage.totals ? `<property name="coverage.functionPct" value="${coverage.totals.functionPct}"/><property name="coverage.linePct" value="${coverage.totals.linePct}"/>` : "";
      const perfProps = opts.run && opts.run.performance ? `<property name="perf.fpsAvg" value="${opts.run.performance.fpsAvg == null ? "" : opts.run.performance.fpsAvg}"/><property name="perf.heapUsedAvgMB" value="${opts.run.performance.heapUsedAvgMB == null ? "" : opts.run.performance.heapUsedAvgMB}"/>` : "";
      const net = run.network;
      const netProps = net ? `<property name="network.total" value="${net.total || 0}"/><property name="network.failed" value="${net.failed || 0}"/>` : "";
      const pre = run.preflight;
      const preProps = pre ? `<property name="preflight.firstFrameMs" value="${pre.firstFrameMs == null ? "" : pre.firstFrameMs}"/><property name="preflight.missingApis" value="${pre.apis && pre.apis.missing ? pre.apis.missing.length : 0}"/>` : "";
      return `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="${xmlEsc(suiteName)}" tests="${Math.max(1, total)}" failures="${total}" errors="0" time="${time}">
  <properties>${covProps}${perfProps}${netProps}${preProps}</properties>
  <testcase classname="wxgame.run" name="run-summary" time="${time}"/>
  ${passCase}
  ${cases}
  ${perfCases}
</testsuite>`;
    }
    function writeReport(opts = {}) {
      const artifactsDir = opts.artifactsDir || path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : path.join(__dirname, ".."), "artifacts");
      const reportsDir = path.join(artifactsDir, "reports");
      fs.mkdirSync(reportsDir, { recursive: true });
      const p = (n) => String(n).padStart(2, "0");
      const d = /* @__PURE__ */ new Date();
      const stampStr = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      const base = opts.baseName || `report-${stampStr}`;
      const htmlFile = path.isAbsolute(base) ? base + ".html" : path.join(reportsDir, base + ".html");
      const junitFile = path.isAbsolute(base) ? base + ".xml" : path.join(reportsDir, base + ".xml");
      const html = buildHtml(opts);
      const junit = buildJunit(opts);
      fs.writeFileSync(htmlFile, html);
      fs.writeFileSync(junitFile, junit);
      return { htmlFile, junitFile, anomalies: (opts.anomalies || opts.run && opts.run.anomalies || []).length };
    }
    module2.exports = { writeReport, buildHtml, buildJunit, analyzeRun, KIND_RULES };
  }
});

// lib/vision.js
var require_vision = __commonJS({
  "lib/vision.js"(exports2, module2) {
    var { decode } = require_matcher();
    var DEFAULT_PROMPT = `\u4F60\u662F\u5C0F\u6E38\u620F UI \u8D28\u68C0\u5458\u3002\u5224\u65AD\u622A\u56FE\u4E2D\u662F\u5426\u5B58\u5728\u4EE5\u4E0B\u95EE\u9898\uFF1A
1) UI \u5143\u7D20\u91CD\u53E0\u6216\u4E92\u76F8\u906E\u6321\uFF1B2) \u6309\u94AE/\u6587\u5B57\u7F3A\u5931\u3001\u88AB\u622A\u65AD\uFF1B3) \u5E03\u5C40\u660E\u663E\u9519\u4F4D\uFF1B
4) \u660E\u663E\u6E32\u67D3\u5F02\u5E38\uFF08\u7EAF\u8272\u5757\u3001\u9ED1\u5757\u3001\u9519\u4F4D\u8D34\u56FE\u3001\u56FE\u7247\u672A\u52A0\u8F7D\uFF09\u3002
\u53EA\u62A5\u544A\u53EF\u4EE5\u660E\u786E\u770B\u51FA\u7684\u95EE\u9898\uFF0C\u4E0D\u8981\u81C6\u6D4B\uFF0C\u4E0D\u8981\u8BC4\u4EF7\u7F8E\u672F\u98CE\u683C\u3002\u5750\u6807\u4F7F\u7528\u56FE\u7247\u50CF\u7D20\u3002
\u4E25\u683C\u53EA\u8FD4\u56DE JSON\uFF1A{"issues":[{"severity":"error|warn|info","title":"\u7B80\u77ED\u6807\u9898","detail":"\u5177\u4F53\u8BF4\u660E","region":{"x":0,"y":0,"width":0,"height":0}}]}
\u6CA1\u6709\u95EE\u9898\u65F6\u8FD4\u56DE {"issues":[]}\u3002`;
    function round(n) {
      return Math.round(n * 10) / 10;
    }
    function median(arr) {
      if (!arr.length) return 0;
      const s = arr.slice().sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
    function sampleCell(png, x0, y0, w, h) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumSq = 0;
      let n = 0;
      for (let y = y0; y < y0 + h; y += 2) {
        for (let x = x0; x < x0 + w; x += 2) {
          const i = (y * png.width + x) * 4;
          const r = png.data[i];
          const g = png.data[i + 1];
          const b = png.data[i + 2];
          const v = (r + g + b) / 3;
          sumR += r;
          sumG += g;
          sumB += b;
          sumSq += v * v;
          n += 1;
        }
      }
      const mean = [sumR / n | 0, sumG / n | 0, sumB / n | 0];
      const meanV = (mean[0] + mean[1] + mean[2]) / 3;
      const variance = Math.max(0, sumSq / n - meanV * meanV);
      return { mean, std: Math.sqrt(variance) };
    }
    function inspectPng(buf, opts = {}) {
      const png = decode(buf);
      const dpr = opts.dpr || 1;
      const cols = opts.cols || 4;
      const rows = opts.rows || 4;
      const cw = Math.floor(png.width / cols);
      const ch = Math.floor(png.height / rows);
      const cells = [];
      for (let ry = 0; ry < rows; ry++) {
        for (let rx = 0; rx < cols; rx++) {
          const stat = sampleCell(png, rx * cw, ry * ch, cw, ch);
          cells.push({
            rx,
            ry,
            x: rx * cw,
            y: ry * ch,
            width: cw,
            height: ch,
            mean: stat.mean,
            std: round(stat.std),
            luminance: (stat.mean[0] + stat.mean[1] + stat.mean[2]) / 3
          });
        }
      }
      const mainColor = [
        median(cells.map((c) => c.mean[0])),
        median(cells.map((c) => c.mean[1])),
        median(cells.map((c) => c.mean[2]))
      ];
      const uniform = cells.map((c) => c.std < 3.2);
      const visited = /* @__PURE__ */ new Set();
      const findings = [];
      const idx = (rx, ry) => ry * cols + rx;
      for (let ry = 0; ry < rows; ry++) {
        for (let rx = 0; rx < cols; rx++) {
          const start2 = idx(rx, ry);
          if (!uniform[start2] || visited.has(start2)) continue;
          const comp = [];
          const stack = [[rx, ry]];
          visited.add(start2);
          while (stack.length) {
            const [cx, cy] = stack.pop();
            comp.push(cells[idx(cx, cy)]);
            for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
              if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
              const ni = idx(nx, ny);
              if (!uniform[ni] || visited.has(ni)) continue;
              visited.add(ni);
              stack.push([nx, ny]);
            }
          }
          if (comp.length < 4) continue;
          const avg = [0, 1, 2].map((k) => comp.reduce((a, c) => a + c.mean[k], 0) / comp.length);
          const dist = Math.sqrt(
            (avg[0] - mainColor[0]) ** 2 + (avg[1] - mainColor[1]) ** 2 + (avg[2] - mainColor[2]) ** 2
          );
          if (dist < 48) continue;
          const x0 = Math.min(...comp.map((c) => c.x));
          const y0 = Math.min(...comp.map((c) => c.y));
          const x1 = Math.max(...comp.map((c) => c.x + c.width));
          const y1 = Math.max(...comp.map((c) => c.y + c.height));
          findings.push({
            source: "heuristic",
            severity: "warn",
            title: "\u7591\u4F3C\u672A\u6E32\u67D3\u7684\u7EAF\u8272\u533A\u5757",
            detail: `\u68C0\u6D4B\u5230 ${comp.length} \u4E2A\u8FDE\u7EED\u7EAF\u8272\u7F51\u683C\uFF0C\u4E0E\u753B\u9762\u4E3B\u8272\u5DEE\u5F02 ${Math.round(dist)}\uFF0C\u53EF\u80FD\u662F\u56FE\u7247\u672A\u52A0\u8F7D\u6216\u5143\u7D20\u672A\u7ED8\u5236\u3002`,
            region: {
              x: Math.round(x0 / dpr),
              y: Math.round(y0 / dpr),
              width: Math.round((x1 - x0) / dpr),
              height: Math.round((y1 - y0) / dpr)
            },
            imageRegion: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
          });
        }
      }
      const lums = cells.map((c) => c.luminance);
      const meanLum = lums.reduce((a, b) => a + b, 0) / lums.length;
      const overallStd = Math.sqrt(lums.reduce((a, b) => a + (b - meanLum) ** 2, 0) / lums.length);
      if (overallStd < 4) {
        findings.push({
          source: "heuristic",
          severity: "info",
          title: "\u753B\u9762\u7EC6\u8282\u8FC7\u5C11",
          detail: `\u6574\u5C4F\u4EAE\u5EA6\u6807\u51C6\u5DEE\u4EC5 ${round(overallStd)}\uFF0C\u82E5\u6B64\u65F6\u5E94\u5728\u6E38\u620F\u4E2D\uFF0C\u53EF\u80FD\u5B58\u5728\u6E32\u67D3\u505C\u6B62\u3002`,
          region: { x: 0, y: 0, width: Math.round(png.width / dpr), height: Math.round(png.height / dpr) }
        });
      }
      return {
        width: png.width,
        height: png.height,
        dpr,
        grid: { cols, rows },
        uniformCells: uniform.filter(Boolean).length,
        overallStd: round(overallStd),
        mainColor: mainColor.map((v) => Math.round(v)),
        findings,
        cells: cells.map((c) => ({ rx: c.rx, ry: c.ry, std: c.std, mean: c.mean }))
      };
    }
    function extractJson(text) {
      if (!text) return null;
      const s = String(text);
      const start2 = s.indexOf("{");
      const end = s.lastIndexOf("}");
      if (start2 < 0 || end <= start2) return null;
      try {
        return JSON.parse(s.slice(start2, end + 1));
      } catch (e) {
        return null;
      }
    }
    async function callVisionModel(buf, opts = {}) {
      const endpoint = opts.endpoint || process.env.MINIGAME_VISION_ENDPOINT;
      const model = opts.model || process.env.MINIGAME_VISION_MODEL;
      const apiKey = opts.apiKey || process.env.MINIGAME_VISION_API_KEY;
      if (!endpoint || !model) {
        return { configured: false, reason: "\u672A\u914D\u7F6E MINIGAME_VISION_ENDPOINT / MINIGAME_VISION_MODEL" };
      }
      if (typeof fetch !== "function") {
        return { configured: false, reason: "\u5F53\u524D Node \u4E0D\u652F\u6301 fetch\uFF08\u9700\u8981 Node 18+\uFF09" };
      }
      const url = String(endpoint).replace(/\/+$/, "") + "/chat/completions";
      const body = {
        model,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: opts.prompt || DEFAULT_PROMPT },
              { type: "image_url", image_url: { url: `data:image/png;base64,${buf.toString("base64")}` } }
            ]
          }
        ]
      };
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
          },
          body: JSON.stringify(body)
        });
        if (!res.ok) return { configured: true, error: `HTTP ${res.status}` };
        const data = await res.json();
        const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "";
        const parsed = extractJson(text);
        return { configured: true, ok: true, raw: text, issues: parsed && parsed.issues || [] };
      } catch (e) {
        return { configured: true, error: e.message };
      }
    }
    function normalizeIssue(issue, dpr, source) {
      const r = issue.region || null;
      return {
        source: source || issue.source || "vision",
        severity: ["error", "warn", "info"].indexOf(issue.severity) >= 0 ? issue.severity : "warn",
        title: String(issue.title || "\u89C6\u89C9\u95EE\u9898").slice(0, 120),
        detail: String(issue.detail || "").slice(0, 600),
        region: r ? {
          x: Math.round((r.x || 0) / dpr),
          y: Math.round((r.y || 0) / dpr),
          width: Math.round((r.width || 0) / dpr),
          height: Math.round((r.height || 0) / dpr)
        } : null,
        imageRegion: r || null
      };
    }
    async function analyzeImage(buf, opts = {}) {
      const dpr = opts.dpr || 1;
      const heuristic = inspectPng(buf, { dpr, cols: opts.cols, rows: opts.rows });
      const vision = await callVisionModel(buf, opts);
      const issues = heuristic.findings.slice();
      for (const it of vision.issues || []) issues.push(normalizeIssue(it, dpr, "vision"));
      return { size: { width: heuristic.width, height: heuristic.height }, heuristic, vision, issues };
    }
    module2.exports = { analyzeImage, inspectPng, callVisionModel, DEFAULT_PROMPT, extractJson };
  }
});

// lib/network.js
var require_network = __commonJS({
  "lib/network.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var SKIP_HEADERS = /* @__PURE__ */ new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);
    var MAX_BODY_CHARS = 1.5 * 1024 * 1024;
    var NetworkMonitor = class {
      constructor(driver, opts = {}) {
        this.driver = driver;
        this.maxRecords = opts.maxRecords || 400;
        this.records = /* @__PURE__ */ new Map();
        this.failures = [];
        this.running = false;
        this.throttle = null;
        this._offs = [];
        this.startedAt = null;
        this.recording = false;
        this.recorded = [];
        this.inject = null;
        this.replay = null;
        this.fetchOn = false;
        this._offFetch = null;
      }
      async start() {
        const cdp = this.driver.cdp;
        try {
          await cdp.send("Network.enable", {
            maxTotalBufferSize: 20 * 1024 * 1024,
            maxResourceBufferSize: 5 * 1024 * 1024
          });
        } catch (e) {
          if (!/already|enable/i.test(String(e && e.message || e))) throw e;
        }
        this._offs.push(cdp.on("Network.requestWillBeSent", (p) => this._onRequest(p)));
        this._offs.push(cdp.on("Network.responseReceived", (p) => this._onResponse(p)));
        this._offs.push(cdp.on("Network.loadingFailed", (p) => this._onFailed(p)));
        this._offs.push(cdp.on("Network.loadingFinished", (p) => this._onFinished(p)));
        this.running = true;
        this.startedAt = (/* @__PURE__ */ new Date()).toISOString();
        return { started: true, at: this.startedAt };
      }
      _onRequest(p) {
        if (!p || !p.requestId) return;
        this.records.set(p.requestId, {
          requestId: p.requestId,
          url: p.request && p.request.url || "",
          method: p.request && p.request.method || "GET",
          type: p.type || "",
          startedAt: Date.now(),
          status: null,
          ok: null
        });
        if (this.records.size > this.maxRecords) {
          const first = this.records.keys().next().value;
          this.records.delete(first);
        }
      }
      _onResponse(p) {
        const rec = p && this.records.get(p.requestId);
        if (!rec) return;
        const res = p && p.response || {};
        rec.status = res.status;
        rec.mimeType = res.mimeType;
        rec.fromDiskCache = !!res.fromDiskCache;
        rec.dur = Date.now() - rec.startedAt;
        rec.ok = res.status >= 200 && res.status < 400;
        if (this.recording) {
          rec.resHeaders = res.headers || {};
          rec.resType = p.type || "";
        }
        if (!rec.ok) {
          this.failures.push({
            kind: "networkError",
            url: rec.url,
            status: rec.status,
            method: rec.method,
            dur: rec.dur,
            at: (/* @__PURE__ */ new Date()).toISOString()
          });
        }
      }
      _onFailed(p) {
        const rec = p && this.records.get(p.requestId);
        if (!rec) return;
        rec.ok = false;
        rec.error = p && p.errorText || "loadingFailed";
        rec.dur = Date.now() - rec.startedAt;
        if (p && p.canceled) return;
        this.failures.push({
          kind: "networkFail",
          url: rec.url,
          error: rec.error,
          method: rec.method,
          dur: rec.dur,
          at: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      // 请求完成后抓取响应体（仅在录制中）
      async _onFinished(p) {
        if (!this.recording || !p || !p.requestId) return;
        const rec = this.records.get(p.requestId);
        if (!rec || rec.status == null) return;
        try {
          const r = await this.driver.cdp.send("Network.getResponseBody", { requestId: p.requestId }, 5e3);
          if (!r || !r.body || r.body.length > MAX_BODY_CHARS) return;
          this.recorded.push({
            url: rec.url,
            method: rec.method,
            status: rec.status,
            mimeType: rec.mimeType || "",
            headers: rec.resHeaders || {},
            type: rec.resType || rec.type || "",
            // 文本响应保留原文便于人工修改，二进制保留 base64
            ...r.base64Encoded ? { body: r.body } : { text: r.body }
          });
        } catch (e) {
        }
      }
      // 弱网 / 离线模拟；下载上传单位 KB/s，0 表示不限速
      async emulate({ offline = false, latencyMs = 0, downloadKbps = 0, uploadKbps = 0 } = {}) {
        const params = {
          offline: !!offline,
          latency: latencyMs || 0,
          downloadThroughput: downloadKbps > 0 ? Math.floor(downloadKbps * 1024 / 8) : -1,
          uploadThroughput: uploadKbps > 0 ? Math.floor(uploadKbps * 1024 / 8) : -1,
          connectionType: offline ? "none" : latencyMs > 0 ? "cellular3g" : "wifi"
        };
        await this.driver.cdp.send("Network.emulateNetworkConditions", params);
        this.throttle = { offline: !!offline, latencyMs: latencyMs || 0, downloadKbps: downloadKbps || 0, uploadKbps: uploadKbps || 0 };
        return this.throttle;
      }
      // ---------- 录制 / 回放 ----------
      async startRecord() {
        if (!this.running) await this.start();
        this.recording = true;
        this.recorded = [];
        return { recording: true, startedAt: (/* @__PURE__ */ new Date()).toISOString() };
      }
      async stopRecord(file) {
        this.recording = false;
        const entries = this.recorded;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ version: 1, at: (/* @__PURE__ */ new Date()).toISOString(), entries }, null, 2));
        return { file, count: entries.length, bytes: fs.statSync(file).size };
      }
      // 回放：命中的请求直接返回录制结果，未命中的放行（strict=true 时判为失败）
      async startReplay(file, { strict = false } = {}) {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        const entries = Array.isArray(data) ? data : data.entries || [];
        const exact = /* @__PURE__ */ new Map();
        const loose = /* @__PURE__ */ new Map();
        for (const e of entries) {
          const k = `${e.method} ${e.url}`;
          if (!exact.has(k)) exact.set(k, e);
          const lk = `${e.method} ${e.url.split("?")[0]}`;
          if (!loose.has(lk)) loose.set(lk, e);
        }
        await this._enableFetch();
        this.replay = { file, exact, loose, strict: !!strict, hits: 0, misses: [] };
        return { replaying: true, file, entries: entries.length, strict: !!strict };
      }
      // ---------- 资源加载失败注入 ----------
      // urlPattern 为正则（如 "\\.png(\\?|$)"）；mode=fail 直接失败（可用 errorReason 指定失败类型），
      // mode=slow 延迟 delayMs 后放行（模拟超时）。resourceType 如 Image / Media / Script / XHR
      async injectFail({ urlPattern = ".*", resourceType = null, mode = "fail", delayMs = 0, errorReason = "Failed" } = {}) {
        let pattern;
        try {
          pattern = new RegExp(urlPattern);
        } catch (e) {
          throw new Error("urlPattern \u4E0D\u662F\u5408\u6CD5\u6B63\u5219: " + e.message);
        }
        await this._enableFetch();
        this.inject = {
          urlPattern,
          pattern,
          resourceType: resourceType || null,
          mode: mode === "slow" ? "slow" : "fail",
          delayMs: delayMs || 0,
          errorReason: errorReason || "Failed",
          count: 0,
          samples: []
        };
        return { injected: true, urlPattern, resourceType: this.inject.resourceType, mode: this.inject.mode, delayMs: this.inject.delayMs, errorReason: this.inject.errorReason };
      }
      async _enableFetch() {
        if (this.fetchOn) return;
        await this.driver.cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
        this.fetchOn = true;
        this._offFetch = this.driver.cdp.on("Fetch.requestPaused", (p) => this._onPaused(p));
      }
      async _disableFetch() {
        if (this._offFetch) this._offFetch();
        this._offFetch = null;
        this.fetchOn = false;
        this.inject = null;
        this.replay = null;
        try {
          await this.driver.cdp.send("Fetch.disable");
        } catch (e) {
        }
      }
      // Fetch 拦截到的请求必须被处理（continue/fulfill/fail），否则请求会一直挂起
      _onPaused(p) {
        const cdp = this.driver.cdp;
        const id = p && p.requestId;
        if (!id) return Promise.resolve();
        const url = p.request && p.request.url || "";
        const method = (p.request && p.request.method || "GET").toUpperCase();
        const cont = () => cdp.send("Fetch.continueRequest", { requestId: id }).catch(() => null);
        const fail = (reason) => cdp.send("Fetch.failRequest", { requestId: id, errorReason: reason || "Failed" }).catch(() => null);
        if (this.replay) {
          const key = `${method} ${url}`;
          const q = url.indexOf("?");
          const hit = this.replay.exact.get(key) || (q > 0 ? this.replay.loose.get(`${method} ${url.slice(0, q)}`) : null);
          if (hit) {
            this.replay.hits += 1;
            const body = hit.body || Buffer.from(hit.text || "", "utf8").toString("base64");
            const responseHeaders = Object.entries(hit.headers || {}).filter(([name]) => !SKIP_HEADERS.has(String(name).toLowerCase())).map(([name, value]) => ({ name: String(name), value: String(value) }));
            return cdp.send("Fetch.fulfillRequest", { requestId: id, responseCode: hit.status || 200, responseHeaders, body }).catch(() => null);
          }
          if (this.replay.misses.length < 50) this.replay.misses.push(key);
          if (this.replay.strict) return fail("Failed");
          return cont();
        }
        if (this.inject) {
          const inj = this.inject;
          const typeOk = !inj.resourceType || p.resourceType === inj.resourceType;
          if (typeOk && inj.pattern.test(url)) {
            inj.count += 1;
            if (inj.samples.length < 30) inj.samples.push({ url, type: p.resourceType || "" });
            if (inj.mode === "slow") {
              setTimeout(() => {
                cont();
              }, inj.delayMs);
              return Promise.resolve();
            }
            return fail(inj.errorReason);
          }
        }
        return cont();
      }
      // 恢复网络：解除弱网、失败注入与回放
      async restore() {
        this.throttle = null;
        try {
          await this.driver.cdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1,
            connectionType: "wifi"
          });
        } catch (e) {
        }
        if (this.fetchOn) await this._disableFetch();
        return { restored: true, throttle: false, injection: false, replay: false };
      }
      list() {
        return Array.from(this.records.values());
      }
      clear() {
        this.records.clear();
        this.failures = [];
        return { cleared: true };
      }
      summary() {
        const all = this.list();
        const byStatus = {};
        const byType = {};
        for (const r of all) {
          const t = r.type || "other";
          byType[t] = (byType[t] || 0) + 1;
          if (r.status != null) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
        }
        const slowest = all.filter((r) => typeof r.dur === "number").sort((a, b) => b.dur - a.dur).slice(0, 10).map((r) => ({ url: r.url, status: r.status, dur: r.dur, type: r.type }));
        const out = {
          startedAt: this.startedAt,
          total: all.length,
          failed: this.failures.length,
          failures: this.failures.slice(0, 60),
          byStatus,
          byType,
          slowest,
          throttle: this.throttle
        };
        if (this.inject) out.injection = { urlPattern: this.inject.urlPattern, resourceType: this.inject.resourceType, mode: this.inject.mode, count: this.inject.count, samples: this.inject.samples.slice(0, 10) };
        if (this.replay) out.replay = { file: this.replay.file, hits: this.replay.hits, misses: this.replay.misses.slice(0, 10), strict: this.replay.strict };
        if (this.recording) out.recording = true;
        return out;
      }
      async stop() {
        for (const off of this._offs) {
          try {
            off();
          } catch (e) {
          }
        }
        this._offs = [];
        this.running = false;
        this.recording = false;
        return this.summary();
      }
    };
    module2.exports = { NetworkMonitor };
  }
});

// lib/pipeline.js
var require_pipeline = __commonJS({
  "lib/pipeline.js"(exports2, module2) {
    var { SourceResolver } = require_sourcemap();
    var { Tracer } = require_tracer();
    var { CoverageCollector } = require_coverage();
    var { PerfSampler, baselinePath, loadBaseline, comparePerf } = require_perf();
    var { NetworkMonitor } = require_network();
    var { runExplore } = require_explore();
    var { runAutoplay } = require_autoplay();
    var { analyzeRun, writeReport } = require_report();
    async function runSession(driver, opts = {}) {
      const mode = opts.mode === "autoplay" ? "autoplay" : "explore";
      const resolver = new SourceResolver(driver.cdp, {});
      await resolver.start().catch(() => null);
      const tracer = new Tracer(driver, { captureCdp: true });
      await tracer.start().catch(() => null);
      const coverage = new CoverageCollector(driver.cdp, { resolver });
      await coverage.start().catch(() => null);
      const perf = new PerfSampler(driver);
      await perf.start().catch(() => null);
      const network = new NetworkMonitor(driver);
      await network.start().catch(() => null);
      const common = {
        seconds: opts.seconds === void 0 ? 20 : opts.seconds,
        intervalMs: opts.intervalMs,
        restartX: opts.restartX,
        restartY: opts.restartY,
        // 玩法适配：任意游戏都可通过表达式与动作画像接入，缺省时保持原有通用行为
        stateExpr: opts.stateExpr,
        playerExpr: opts.playerExpr,
        gameOverExpr: opts.gameOverExpr,
        actionProfile: opts.actionProfile,
        dragFrom: opts.dragFrom,
        swipeChance: opts.swipeChance,
        longPressChance: opts.longPressChance,
        tracer,
        resolver,
        perf,
        invariants: opts.invariants || null,
        strictWarnings: opts.strictWarnings === true,
        onLog: opts.onLog
      };
      let summary = null;
      try {
        if (mode === "autoplay") {
          summary = await runAutoplay(driver, {
            ...common,
            maxGames: opts.maxGames
          });
        } else {
          summary = await runExplore(driver, {
            ...common,
            maxActions: opts.maxActions,
            coverage,
            coverageGuided: opts.coverageGuided !== false
          });
        }
      } finally {
        const cap = await coverage.stop().catch(() => null);
        const netSummary = await network.stop().catch(() => null);
        if (summary) {
          try {
            summary.coverage = cap ? await coverage.summarize(cap) : null;
          } catch (e) {
            summary.coverage = null;
          }
          summary.network = netSummary;
          if (!summary.anomalies) summary.anomalies = [];
          const seen = new Set(summary.anomalies.map((a) => `${a.kind}|${a.url || ""}`));
          for (const f of netSummary && netSummary.failures || []) {
            const key = `${f.kind}|${f.url}`;
            if (seen.has(key)) continue;
            seen.add(key);
            summary.anomalies.push({
              at: f.at,
              t: Date.now(),
              kind: f.kind,
              brief: `${f.status || f.error || ""} ${f.url}`.trim(),
              message: `\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25 ${f.status == null ? "" : f.status} ${f.url} ${f.error || ""}`.trim(),
              url: f.url,
              status: f.status,
              dur: f.dur
            });
          }
          summary.anomalyCount = summary.anomalies.length;
          summary.anomalyKinds = [...new Set(summary.anomalies.map((a) => a.kind))];
          if (opts.invariants && typeof opts.invariants.list === "function") {
            summary.invariants = opts.invariants.list();
          }
        }
      }
      if (!summary) summary = { mode, anomalies: [], anomalyCount: 0 };
      const anomalies = summary.anomalies || [];
      const baseFile = opts.baselineFile || baselinePath(driver.artifactsDir);
      const baseline = loadBaseline(baseFile);
      const perfRegression = comparePerf(summary.performance, baseline, opts.thresholds || {});
      const analysis = analyzeRun({
        anomalies,
        coverage: summary.coverage,
        perf: summary.performance,
        baseline,
        thresholds: opts.thresholds || {}
      });
      let report = null;
      if (opts.writeReport !== false) {
        report = writeReport({
          artifactsDir: driver.artifactsDir,
          title: opts.title,
          run: summary,
          anomalies,
          trace: summary.trace || [],
          coverage: summary.coverage,
          analysis,
          analysisText: opts.analysisText,
          embedImages: opts.embedImages !== false,
          baseName: opts.baseName,
          visual: opts.visual || []
        });
      }
      const warnings = summary.warnings || [];
      const strictWarnFail = opts.strictWarnings === true && warnings.length > 0;
      const passed = anomalies.length === 0 && (perfRegression.regressions || []).length === 0 && !strictWarnFail;
      return {
        mode,
        summary,
        coverage: summary.coverage,
        analysis,
        perf: summary.performance,
        baseline,
        baselineFile: baseFile,
        perfRegression,
        report,
        passed,
        warnings,
        strictWarnings: opts.strictWarnings === true,
        _coverage: coverage,
        _tracer: tracer,
        _resolver: resolver
      };
    }
    module2.exports = { runSession };
  }
});

// lib/diff.js
var require_diff = __commonJS({
  "lib/diff.js"(exports2, module2) {
    var { PNG } = require_png();
    var { decode } = require_matcher();
    function diffPng(aBuf, bBuf, threshold = 24) {
      const A = decode(aBuf);
      const B = decode(bBuf);
      if (A.width !== B.width || A.height !== B.height) {
        return {
          sizeMismatch: true,
          baseline: { width: A.width, height: A.height },
          current: { width: B.width, height: B.height }
        };
      }
      const w = A.width;
      const h = A.height;
      const out = new PNG({ width: w, height: h });
      let changed = 0;
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const dr = Math.abs(A.data[i] - B.data[i]);
          const dg = Math.abs(A.data[i + 1] - B.data[i + 1]);
          const db = Math.abs(A.data[i + 2] - B.data[i + 2]);
          const delta = Math.max(dr, dg, db);
          const hit = delta > threshold;
          if (hit) {
            changed++;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            out.data[i] = 255;
            out.data[i + 1] = 64;
            out.data[i + 2] = 64;
            out.data[i + 3] = 255;
          } else {
            const g = Math.round((A.data[i] + A.data[i + 1] + A.data[i + 2]) / 3);
            out.data[i] = g;
            out.data[i + 1] = g;
            out.data[i + 2] = g;
            out.data[i + 3] = 128;
          }
        }
      }
      return {
        sizeMismatch: false,
        width: w,
        height: h,
        threshold,
        changedPixels: changed,
        diffRatio: Math.round(changed / (w * h) * 1e4) / 1e4,
        boundingBox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
        diffBuffer: PNG.sync.write(out)
      };
    }
    module2.exports = { diffPng };
  }
});

// lib/invariants.js
var require_invariants = __commonJS({
  "lib/invariants.js"(exports2, module2) {
    var BUILTIN = {
      finite: {
        desc: "\u6570\u503C\u5FC5\u987B\u6709\u9650\uFF08\u4E0D\u662F NaN / Infinity\uFF09",
        build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||isFinite(v)})()`
      },
      nonNegative: {
        desc: "\u6570\u503C\u5FC5\u987B\u975E\u8D1F",
        build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||(isFinite(v)&&v>=0)})()`
      },
      range: {
        desc: "\u6570\u503C\u843D\u5728 [min, max] \u533A\u95F4\u5185",
        build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||(isFinite(v)&&v>=${Number(p.min)}&&v<=${Number(p.max)})})()`
      },
      arrayMax: {
        desc: "\u6570\u7EC4\u957F\u5EA6\u4E0D\u8D85\u8FC7 max",
        build: (p) => `(function(){var v=${p.expr};return !Array.isArray(v)||v.length<=${Number(p.max)}})()`
      }
    };
    var InvariantEngine = class {
      constructor() {
        this.items = /* @__PURE__ */ new Map();
      }
      // expr 需返回真值表示「成立」；未传表达式时直接记录为待办不变量
      set(name, expr, opts = {}) {
        if (!name) throw new Error("\u4E0D\u53D8\u91CF\u9700\u8981 name");
        const item = {
          name: String(name),
          expr: String(expr || "true"),
          message: opts.message || `\u4E0D\u53D8\u91CF\u5931\u8D25: ${name}`,
          severity: opts.severity || "high"
        };
        this.items.set(item.name, item);
        return item;
      }
      clear(name) {
        if (!name) {
          this.items.clear();
          return { cleared: "all" };
        }
        this.items.delete(String(name));
        return { cleared: String(name) };
      }
      list() {
        return Array.from(this.items.values());
      }
      // 按内置模板生成表达式。模板是「常见兜底约束」：数值必须是有限数、非负、落在区间内，数组长度不超上限
      builtin(name, params = {}) {
        const t = BUILTIN[name];
        if (!t) throw new Error(`\u6CA1\u6709\u5185\u7F6E\u6A21\u677F ${name}\uFF0C\u53EF\u9009\uFF1A${Object.keys(BUILTIN).join(" / ")}`);
        if (!params.expr) throw new Error(`${name} \u9700\u8981 expr\uFF08\u8FD4\u56DE\u6570\u503C\u6216\u6570\u7EC4\u7684\u8868\u8FBE\u5F0F\uFF09`);
        let expr = t.build(params);
        return this.set(params.name || `${name}: ${params.expr}`, expr, { message: params.message, severity: params.severity });
      }
      // 挖掘数值区间：在正常运行中反复求值若干表达式，记录每个数值路径出现过的最小值与最大值，
      // 生成「始终落在 [min, max] 内」的候选不变量。只是候选：采样期间没出现的越界值仍可能存在
      async mineRanges(driver, opts = {}) {
        const roots = (Array.isArray(opts.exprs) && opts.exprs.length ? opts.exprs : ["GameGlobal.databus"]).map(String);
        const samples = opts.samples > 0 ? Math.round(opts.samples) : 20;
        const intervalMs = opts.intervalMs >= 0 ? opts.intervalMs : 200;
        const stats = /* @__PURE__ */ new Map();
        const errors = [];
        const walk = (root, depth2) => {
          const out = {};
          const visit = (base, v, d) => {
            if (typeof v === "number") {
              out[base] = v;
              return;
            }
            if (!v || typeof v !== "object" || d <= 0) return;
            for (const k of Object.keys(v).slice(0, 200)) {
              if (!/^[A-Za-z_$][\w$]*$/.test(k)) continue;
              try {
                visit(base + "." + k, v[k], d - 1);
              } catch (e) {
              }
            }
          };
          try {
            const v = ROOT();
            if (Array.isArray(v)) {
              out[root + ".length"] = v.length;
              return out;
            }
            visit(root, v, depth2);
          } catch (e) {
            out._error = e && e.message || String(e);
          }
          return out;
        };
        const depth = opts.depth > 0 ? Math.round(opts.depth) : 3;
        for (let i = 0; i < samples; i++) {
          for (const r of roots) {
            let flat;
            try {
              flat = await driver.eval(`(${walk.toString().replace("ROOT", "() => (" + r + ")")})(${JSON.stringify(r)}, ${depth})`);
              if (typeof flat === "string") flat = JSON.parse(flat);
            } catch (e) {
              if (!errors.some((x) => x.expr === r)) errors.push({ expr: r, error: e && e.message || String(e) });
              continue;
            }
            if (flat && flat._error) {
              if (!errors.some((x) => x.expr === r && x.error === flat._error)) errors.push({ expr: r, error: flat._error });
              continue;
            }
            if (!flat || typeof flat !== "object") continue;
            for (const [k, v] of Object.entries(flat)) {
              if (typeof v !== "number" || !Number.isFinite(v)) continue;
              const st = stats.get(k) || { min: v, max: v, n: 0 };
              st.min = Math.min(st.min, v);
              st.max = Math.max(st.max, v);
              st.n += 1;
              stats.set(k, st);
            }
          }
          if (intervalMs && i < samples - 1) await new Promise((res) => setTimeout(res, intervalMs));
        }
        const items = Array.from(stats.entries()).filter(([, st]) => st.n >= 2).map(([path, st]) => ({
          name: `range: ${path}`,
          path,
          min: st.min,
          max: st.max,
          samples: st.n,
          expr: BUILTIN.range.build({ expr: path, min: st.min, max: st.max })
        }));
        return { exprs: roots, samples, items, errors };
      }
      // 批量登记（挖掘结果或文件里的不变量列表）
      load(items, opts = {}) {
        const list = Array.isArray(items) ? items : items && items.items || [];
        const added = [];
        for (const it of list) {
          if (!it || !it.expr) continue;
          added.push(this.set(it.name || it.expr, it.expr, { message: it.message, severity: it.severity || opts.severity }));
        }
        return { added: added.length, total: this.list() };
      }
      // 逐个求值，返回结构化结果；单个表达式出错也视为违反（并带上 error）
      async check(driver) {
        const results = [];
        const violations = [];
        for (const inv of this.items.values()) {
          let ok = false;
          let error = null;
          try {
            ok = !!await driver.eval(inv.expr);
          } catch (e) {
            error = e && e.message || String(e);
          }
          results.push({ name: inv.name, ok, error });
          if (!ok) {
            violations.push({
              name: inv.name,
              expr: inv.expr,
              message: inv.message,
              severity: inv.severity,
              error
            });
          }
        }
        return { checked: results.length, violations, results };
      }
    };
    module2.exports = { InvariantEngine, BUILTIN };
  }
});

// lib/fuzz.js
var require_fuzz = __commonJS({
  "lib/fuzz.js"(exports2, module2) {
    var { sleep } = require_driver();
    var WARN_KINDS = /* @__PURE__ */ new Set(["consoleWarn"]);
    var ANOMALY_COOLDOWN_MS = 2500;
    function mulberry32(seed) {
      let a = seed >>> 0;
      return function() {
        a = a + 1831565813 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
      };
    }
    async function runFuzz(driver, opts = {}) {
      const seconds = opts.seconds ?? 15;
      const maxActions = opts.maxActions ?? 0;
      const intervalMs = opts.intervalMs ?? 120;
      const seed = opts.seed == null ? Date.now() : opts.seed;
      const checkResponse = opts.checkResponse !== false;
      const responseEvery = Math.max(1, opts.responseEvery || 2);
      const flagDeadZones = opts.flagDeadZones === true;
      const tracer = opts.tracer || null;
      const log = opts.onLog || (() => {
      });
      const rng = mulberry32(seed);
      const anomalies = [];
      const warnings = [];
      const lastAt = /* @__PURE__ */ new Map();
      const byType = {};
      const dead = /* @__PURE__ */ new Map();
      const t0 = Date.now();
      const recordAnomaly = (kind, detail = {}, force = false) => {
        const now = Date.now();
        if (!force && now - (lastAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null;
        lastAt.set(kind, now);
        const ev = { t: (/* @__PURE__ */ new Date()).toISOString(), at: (/* @__PURE__ */ new Date()).toISOString(), kind, ...detail };
        anomalies.push(ev);
        return ev;
      };
      const captureHash = async () => {
        try {
          const shot = await driver.screenshot();
          return driver.screenHash(shot).hash;
        } catch (e) {
          return null;
        }
      };
      const L = await driver.layout({ refresh: true });
      const W = L.gameW;
      const H = L.gameH;
      const pick = (min, max) => Math.round(min + rng() * (max - min));
      const center = () => ({ x: pick(30, W - 30), y: pick(80, H - 80) });
      const actions = [];
      let stateFailures = 0;
      let i = 0;
      const deadline = t0 + seconds * 1e3;
      try {
        log(`[fuzz] \u5F00\u59CB seed=${seed} canvas=${W}x${H}`);
        while (Date.now() < deadline && (maxActions === 0 || i < maxActions)) {
          let state;
          try {
            state = await driver.state();
            stateFailures = 0;
          } catch (e) {
            stateFailures++;
            if (stateFailures >= 5) {
              recordAnomaly("state_unavailable", { brief: e.message });
              break;
            }
            await sleep(300);
            continue;
          }
          if (tracer) {
            let fresh = [];
            try {
              fresh = await tracer.sync();
            } catch (e) {
              fresh = [];
            }
            for (const ev of fresh) {
              if (WARN_KINDS.has(ev.kind) && !opts.strictWarnings) {
                warnings.push(ev);
                continue;
              }
              recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true);
            }
          }
          const r = rng();
          let type;
          if (r < 0.26) type = "tap";
          else if (r < 0.44) type = "multiTouch";
          else if (r < 0.6) type = "rapidTap";
          else if (r < 0.72) type = "longPress";
          else if (r < 0.84) type = "edgeTap";
          else if (r < 0.92) type = "outOfBounds";
          else type = "drag";
          byType[type] = (byType[type] || 0) + 1;
          const doCheck = checkResponse && type !== "drag" && i % responseEvery === 0;
          const beforeHash = doCheck ? await captureHash() : null;
          let point = center();
          let detail = {};
          try {
            if (type === "tap") {
              await driver.tapGame(point.x, point.y);
            } else if (type === "multiTouch") {
              const p2 = center();
              const a = driver.gameToPage(point.x, point.y);
              const b = driver.gameToPage(p2.x, p2.y);
              await driver.cdp.touch(
                [
                  { x: a.x, y: a.y, id: 1 },
                  { x: b.x, y: b.y, id: 2 }
                ],
                { holdMs: 60 }
              );
              detail = { second: { x: p2.x, y: p2.y } };
            } else if (type === "rapidTap") {
              const times = 4 + Math.floor(rng() * 6);
              for (let k = 0; k < times; k++) {
                await driver.tapGame(point.x, point.y, { holdMs: 20 });
                await sleep(20);
              }
              detail = { times };
            } else if (type === "longPress") {
              const holdMs = 500 + Math.floor(rng() * 900);
              const lp = driver.gameToPage(point.x, point.y);
              await driver.cdp.longPress(lp.x, lp.y, { holdMs });
              detail = { holdMs };
            } else if (type === "edgeTap") {
              const corners = [
                { x: 6, y: 6 },
                { x: W - 6, y: 6 },
                { x: 6, y: H - 6 },
                { x: W - 6, y: H - 6 }
              ];
              point = corners[Math.floor(rng() * corners.length)];
              await driver.tapGame(point.x, point.y);
            } else if (type === "outOfBounds") {
              point = { x: rng() < 0.5 ? -8 : W + 8, y: rng() < 0.5 ? -8 : H + 8 };
              await driver.tapGame(point.x, point.y);
            } else {
              const to = center();
              await driver.dragGame(point, to, { steps: 4, stepMs: 8 });
              detail = { to };
            }
          } catch (e) {
            if (type !== "outOfBounds") recordAnomaly("fuzz_action_failed", { brief: e.message, type }, true);
          }
          let changed = null;
          if (doCheck && beforeHash) {
            await sleep(220);
            const afterHash = await captureHash();
            if (afterHash) changed = afterHash !== beforeHash;
            if (changed === false) {
              const key = `${type}:${Math.round(point.x / 20)}:${Math.round(point.y / 20)}`;
              const d = dead.get(key) || { type, x: point.x, y: point.y, samples: 0 };
              d.samples += 1;
              dead.set(key, d);
            }
          }
          actions.push({ i, type, x: point.x, y: point.y, changed, ...detail });
          i += 1;
          if (i % 20 === 0) log(`[fuzz] ${i} \u6B21\u8F93\u5165 \xB7 \u5F02\u5E38 ${anomalies.length}`);
          await sleep(intervalMs);
        }
      } catch (e) {
        recordAnomaly("fatal", { brief: e.message, stack: e.stack }, true);
      }
      const deadZones = Array.from(dead.values()).filter((d) => d.samples >= 2).sort((a, b) => b.samples - a.samples).slice(0, 20);
      if (flagDeadZones && deadZones.length) {
        recordAnomaly("fuzz_deadzone", {
          brief: `${deadZones.length} \u5904\u70B9\u51FB\u65E0\u753B\u9762\u54CD\u5E94`,
          points: deadZones.slice(0, 10)
        });
      }
      return {
        at: (/* @__PURE__ */ new Date()).toISOString(),
        mode: "fuzz",
        seed,
        durationMs: Date.now() - t0,
        actions: actions.length,
        byType,
        deadZones,
        warningCount: warnings.length,
        warnings: warnings.slice(0, 30),
        anomalyCount: anomalies.length,
        anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
        anomalies,
        trace: tracer ? tracer.all() : []
      };
    }
    module2.exports = { runFuzz };
  }
});

// lib/inject.js
var require_inject = __commonJS({
  "lib/inject.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    async function evalJSON(driver, expr) {
      const raw = await driver.eval(expr);
      return typeof raw === "string" ? JSON.parse(raw) : raw;
    }
    var ROOT_DECL = `const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal`;
    var INSTALL_WXAPI = (spec) => `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = { orig: {}, patched: [], calls: [] })
  const spec = ${JSON.stringify(spec)}
  if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'no wx' })
  const missing = []
  const failed = []
  const safeArgs = (args) => {
    try {
      const s = JSON.stringify(args.length && args[0] !== undefined ? [args[0]] : [])
      return s.length > 400 ? s.slice(0, 400) + '\u2026' : JSON.parse(s)
    } catch (e) { return ['[unserializable]'] }
  }
  const fakeAd = () => {
    const h = { load: [], error: [], close: [] }
    const emit = (k, data) => h[k].slice().forEach((f) => { try { f(data) } catch (e) {} })
    return {
      onLoad: (f) => h.load.push(f), offLoad: (f) => { h.load = h.load.filter((x) => x !== f) },
      onError: (f) => h.error.push(f), offError: (f) => { h.error = h.error.filter((x) => x !== f) },
      onClose: (f) => h.close.push(f), offClose: (f) => { h.close = h.close.filter((x) => x !== f) },
      load: () => Promise.resolve(),
      show: () => {
        setTimeout(() => {
          if (spec.result === 'fail') emit('error', { errCode: 1004, errMsg: 'no ad (sandbox)' })
          else emit('close', { isEnded: spec.result !== 'cancel' })
        }, spec.delayMs || 50)
        return Promise.resolve()
      },
      hide: () => {}, destroy: () => {}
    }
  }
  for (const name of spec.apis) {
    if (S.patched.indexOf(name) >= 0) continue
    const orig = wx[name]
    if (typeof orig !== 'function') { missing.push(name); continue }
    S.orig[name] = orig
    const mode = spec.mode
    const errMsg = spec.errorMessage || (name + ':fail injected')
    const okData = spec.successData || { errMsg: name + ':ok' }
    const handler = function () {
      const args = Array.prototype.slice.call(arguments)
      const opts = args[0] && typeof args[0] === 'object' ? args[0] : {}
      const rec = { api: name, mode, args: safeArgs(args), at: Date.now() }
      S.calls.push(rec)
      if (S.calls.length > 200) S.calls.shift()
      if (spec.fakeAd) { rec.result = 'fakeAd'; return fakeAd() }
      if (mode === 'throw') { rec.result = 'throw'; throw new Error(errMsg) }
      // \u540C\u6B65\u8FD4\u56DE\u6307\u5B9A\u503C\uFF08\u7528\u4E8E getBatteryInfoSync \u8FD9\u7C7B\u5FC5\u987B\u540C\u6B65\u7ED9\u7ED3\u679C\u7684 API\uFF09
      if (mode === 'value') { rec.result = 'value'; return spec.value }
      const ok = mode === 'success'
      const finish = () => {
        if (ok && typeof opts.success === 'function') { try { opts.success(okData) } catch (e) {} }
        if (!ok && typeof opts.fail === 'function') { try { opts.fail({ errMsg }) } catch (e) {} }
        if (typeof opts.complete === 'function') { try { opts.complete(ok ? okData : { errMsg }) } catch (e) {} }
        rec.result = ok ? 'success' : mode
        // \u8BB0\u4E0B\u56DE\u8C03\u7ED9\u51FA\u7684 errMsg\uFF0C\u4FBF\u4E8E\u6838\u5BF9\u6CE8\u5165\u662F\u5426\u751F\u6548
        rec.errMsg = ok ? (okData && okData.errMsg) : errMsg
      }
      const hasCb = typeof opts.success === 'function' || typeof opts.fail === 'function' || typeof opts.complete === 'function'
      if (hasCb) {
        // \u56DE\u8C03\u98CE\u683C\uFF1A\u6309\u6CE8\u5165\u6A21\u5F0F\u56DE\u8C03\u6210\u529F/\u5931\u8D25\uFF1Bhang \u6A21\u5F0F\u6C38\u4E0D\u56DE\u8C03
        if (mode !== 'hang') setTimeout(finish, spec.delayMs || 0)
        return
      }
      // Promise \u98CE\u683C\uFF08\u672A\u4F20\u56DE\u8C03\uFF09\uFF1A\u8FD4\u56DE\u5BF9\u5E94\u7ED3\u679C\u7684 Promise
      if (mode === 'success') { rec.result = 'success'; return Promise.resolve(okData) }
      if (mode === 'fail') { rec.result = 'fail'; return Promise.reject({ errMsg }) }
      return new Promise(() => {})
    }
    try {
      wx[name] = handler
      S.patched.push(name)
    } catch (e) {
      delete S.orig[name]
      failed.push(name + ': ' + (e && e.message))
    }
  }
  return JSON.stringify({ ok: true, patched: S.patched, missing, failed })
})()`;
    var RESTORE_WXAPI = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  if (!S || typeof wx === 'undefined') return JSON.stringify({ ok: true, restored: [] })
  const restored = []
  for (const n of S.patched) { try { wx[n] = S.orig[n]; restored.push(n) } catch (e) {} }
  S.patched = []; S.orig = {}
  return JSON.stringify({ ok: true, restored })
})()`;
    var CALLS_EXPR = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  return JSON.stringify({ calls: S ? S.calls : [] })
})()`;
    var CLEAR_CALLS_EXPR = `(() => {
  ${ROOT_DECL}
  if (root.__autoTestInject) root.__autoTestInject.calls = []
  return JSON.stringify({ ok: true })
})()`;
    async function patchWxApis(driver, spec) {
      const res = await evalJSON(driver, INSTALL_WXAPI(spec));
      if (!res.ok) throw new Error("\u65E0\u6CD5\u6CE8\u5165 wx API: " + (res.reason || "\u672A\u77E5\u539F\u56E0"));
      return res;
    }
    async function restoreWxApis(driver) {
      return evalJSON(driver, RESTORE_WXAPI);
    }
    async function listCalls(driver, { api, limit = 50 } = {}) {
      const { calls } = await evalJSON(driver, CALLS_EXPR);
      const list = api ? calls.filter((c) => c.api === api) : calls;
      return { count: list.length, calls: list.slice(-limit) };
    }
    async function clearCalls(driver) {
      return evalJSON(driver, CLEAR_CALLS_EXPR);
    }
    var SANDBOX = {
      pay: { apis: ["requestPayment"] },
      ad: { apis: ["createRewardedVideoAd", "createInterstitialAd", "createBannerAd"], fakeAd: true },
      share: { apis: ["shareAppMessage", "showShareMenu", "onShareAppMessage"] },
      login: { apis: ["login", "checkSession"], successData: { code: "sandbox-code", errMsg: "login:ok" } }
    };
    SANDBOX.all = {
      apis: [...SANDBOX.pay.apis, ...SANDBOX.ad.apis, ...SANDBOX.share.apis, ...SANDBOX.login.apis],
      fakeAd: true
    };
    function sandboxSpec(kind, result) {
      const preset = SANDBOX[kind] || SANDBOX.all;
      const ok = result !== "fail" && result !== "cancel";
      const cancel = result === "cancel";
      const errMsg = cancel ? "requestPayment:fail cancel" : `${preset.apis[0]}:fail (sandbox ${result})`;
      return {
        apis: preset.apis,
        mode: ok ? "success" : "fail",
        result: ok ? "success" : result,
        fakeAd: !!preset.fakeAd,
        errorMessage: errMsg,
        // 沙箱内成功结果都带 sandbox 标记，便于断言区分真实与沙箱调用
        successData: withSandboxMark(preset.successData || { errMsg: `${preset.apis[0]}:ok` })
      };
    }
    function withSandboxMark(data) {
      return { ...data, errMsg: `${String(data.errMsg || "").replace(/:ok$/, "")}:ok (sandbox)` };
    }
    var CLOCK_EXPR = (rate) => `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = {})
  const failed = []
  if (!S.clock) {
    const _Date = Date
    const _st = setTimeout
    const _si = setInterval
    const _raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame : null
    const C = (S.clock = { rate: 1, baseReal: _Date.now(), baseFake: _Date.now(), original: { Date: _Date, setTimeout: _st, setInterval: _si, requestAnimationFrame: _raf } })
    const real = () => _Date.now()
    const fakeNow = () => C.baseFake + (real() - C.baseReal) * C.rate
    const FakeDate = function () {
      return arguments.length ? new _Date(...arguments) : new _Date(fakeNow())
    }
    FakeDate.prototype = _Date.prototype
    FakeDate.now = fakeNow
    FakeDate.parse = _Date.parse
    FakeDate.UTC = _Date.UTC
    const fastTimeout = function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      return _st(function () { fn.apply(null, args) }, (ms || 0) / C.rate)
    }
    const fastInterval = function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      return _si(function () { fn.apply(null, args) }, (ms || 0) / C.rate)
    }
    // \u5168\u5C40\u5C5E\u6027\u53EF\u80FD\u662F\u53EA\u8BFB\u7684\uFF1A\u8D4B\u503C\u540E\u56DE\u8BFB\u6821\u9A8C\uFF0C\u5199\u4E0D\u8FDB\u53BB\u7684\u8BB0\u5165 failed
    const patch = (name, value) => {
      try { root[name] = value } catch (e) {}
      if (root[name] !== value) failed.push(name)
    }
    patch('Date', FakeDate)
    patch('setTimeout', fastTimeout)
    patch('setInterval', fastInterval)
    // rAF \u65F6\u95F4\u6233\u6309\u500D\u7387\u653E\u5927\uFF1A\u6BCF\u5E27\u7684\u903B\u8F91\u6B65\u957F\u53D8\u5927\uFF0C\u7B49\u4E8E\u6E38\u620F\u903B\u8F91\u5FEB\u8FDB\uFF08\u6E32\u67D3\u4ECD\u662F\u771F\u5B9E\u5E27\u7387\uFF09
    if (_raf) {
      patch('requestAnimationFrame', function (cb) {
        return _raf(function (ts) {
          const now = (typeof ts === 'number') ? ts : real()
          if (C.tsLast == null) { C.tsLast = now; C.tsFake = now }
          C.tsFake += (now - C.tsLast) * C.rate
          C.tsLast = now
          cb(C.tsFake)
        })
      })
    }
  }
  const C = S.clock
  const base = C.baseFake + (C.original.Date.now() - C.baseReal) * C.rate
  C.baseFake = base
  C.baseReal = C.original.Date.now()
  C.rate = ${Number(rate) > 0 ? Number(rate) : 1}
  return JSON.stringify({ ok: true, rate: C.rate, failed })
})()`;
    var CLOCK_STATUS = `(() => {
  ${ROOT_DECL}
  const C = root.__autoTestInject && root.__autoTestInject.clock
  if (!C) return JSON.stringify({ installed: false })
  const realMs = C.original.Date.now() - C.baseReal
  return JSON.stringify({ installed: true, rate: C.rate, realElapsedMs: Math.round(realMs), simulatedMs: Math.round(realMs * C.rate) })
})()`;
    var CLOCK_RESTORE = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  const C = S && S.clock
  if (!C) return JSON.stringify({ ok: true, restored: false })
  const o = C.original
  for (const name of ['Date', 'setTimeout', 'setInterval', 'requestAnimationFrame']) {
    if (!o[name]) continue
    try { root[name] = o[name] } catch (e) {}
  }
  S.clock = null
  return JSON.stringify({ ok: true, restored: true })
})()`;
    async function setClock(driver, rate) {
      return evalJSON(driver, CLOCK_EXPR(rate));
    }
    async function clockStatus(driver) {
      return evalJSON(driver, CLOCK_STATUS);
    }
    async function restoreClock(driver) {
      return evalJSON(driver, CLOCK_RESTORE);
    }
    var STORAGE_EXPR = (spec) => `(() => {
  const spec = ${JSON.stringify(spec)}
  if (typeof wx === 'undefined' || typeof wx.getStorageInfoSync !== 'function') return JSON.stringify({ ok: false, reason: 'no wx storage' })
  const out = { ok: true, mode: spec.mode }
  const all = () => {
    const o = {}
    const keys = wx.getStorageInfoSync().keys || []
    for (const k of keys) { try { o[k] = wx.getStorageSync(k) } catch (e) { o[k] = '[unreadable]' } }
    return o
  }
  try {
    if (spec.mode === 'get') out.data = all()
    else if (spec.mode === 'set') {
      out.keys = []
      for (const k of Object.keys(spec.data || {})) { wx.setStorageSync(k, spec.data[k]); out.keys.push(k) }
    } else if (spec.mode === 'corrupt') {
      // \u4E0D\u4F20 value \u65F6\u6309\u539F\u503C\u7C7B\u578B\u505A\u300C\u622A\u65AD / \u7C7B\u578B\u9519\u4E71\u300D\uFF0C\u6A21\u62DF\u5B58\u6863\u635F\u574F
      const keys = spec.key ? [spec.key] : (wx.getStorageInfoSync().keys || [])
      out.corrupted = []
      for (const k of keys) {
        let cur
        try { cur = wx.getStorageSync(k) } catch (e) { cur = undefined }
        const v = spec.value !== undefined ? spec.value
          : typeof cur === 'string' ? cur.slice(0, Math.max(0, cur.length >> 1)) + '{{{'
          : cur && typeof cur === 'object' ? '[object Object]'
          : typeof cur === 'number' ? 'NaN' : null
        wx.setStorageSync(k, v)
        out.corrupted.push({ key: k, from: typeof cur, to: typeof v })
      }
    } else if (spec.mode === 'clear') { wx.clearStorageSync() }
    else if (spec.mode === 'restore') {
      // \u6062\u590D\u5230\u5907\u4EFD\u5FEB\u7167\uFF1A\u5907\u4EFD\u4E4B\u540E\u65B0\u589E\u7684 key \u4E00\u5E76\u5220\u9664\uFF0C\u907F\u514D\u6D4B\u8BD5\u6B8B\u7559\u6C61\u67D3\u5B58\u6863
      const wanted = spec.data || {}
      const removed = []
      for (const k of (wx.getStorageInfoSync().keys || [])) {
        if (!Object.prototype.hasOwnProperty.call(wanted, k)) { wx.removeStorageSync(k); removed.push(k) }
      }
      for (const k of Object.keys(wanted)) wx.setStorageSync(k, wanted[k])
      out.keys = Object.keys(wanted)
      out.removed = removed
    } else if (spec.mode === 'backup') { out.data = all(); out.count = Object.keys(out.data).length }
  } catch (e) {
    out.ok = false
    out.error = String((e && e.message) || e)
  }
  return JSON.stringify(out)
})()`;
    var lastBackup = null;
    function readBackupFile(file) {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u5907\u4EFD\u6587\u4EF6\u4E0D\u662F\u5B58\u6863\u5BF9\u8C61: " + file);
      return data;
    }
    function latestBackupFile(artifactsDir) {
      const dir = path.join(artifactsDir, "traces");
      if (!fs.existsSync(dir)) return null;
      const list = fs.readdirSync(dir).filter((f) => /^storage-backup-.*\.json$/.test(f)).sort();
      return list.length ? path.join(dir, list[list.length - 1]) : null;
    }
    function deviceSpec(kind, args = {}) {
      if (kind === "battery") {
        const level = Math.max(0, Math.min(100, Number(args.level == null ? 20 : args.level)));
        const isCharging = args.charging === true;
        return [
          { apis: ["getBatteryInfoSync"], mode: "value", value: { level, isCharging } },
          { apis: ["getBatteryInfo"], mode: "success", successData: { level, isCharging, errMsg: "getBatteryInfo:ok" } }
        ];
      }
      if (kind === "location") {
        const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;
        return [
          {
            apis: ["getLocation"],
            mode: "success",
            successData: {
              latitude: num(args.latitude, 31.2304),
              longitude: num(args.longitude, 121.4737),
              speed: num(args.speed, 0),
              accuracy: num(args.accuracy, 30),
              altitude: 0,
              verticalAccuracy: 0,
              horizontalAccuracy: num(args.accuracy, 30),
              errMsg: "getLocation:ok"
            }
          }
        ];
      }
      if (kind === "network") {
        const type = ["wifi", "2g", "3g", "4g", "5g", "none", "unknown"].includes(args.networkType) ? args.networkType : "wifi";
        return [{ apis: ["getNetworkType"], mode: "success", successData: { networkType: type, errMsg: "getNetworkType:ok" } }];
      }
      throw new Error("\u4E0D\u652F\u6301\u7684\u8BBE\u5907\u6A21\u62DF\u7C7B\u578B: " + kind + "\uFF08\u53EF\u9009 battery | location | network\uFF09");
    }
    async function storageOp(driver, spec, opts = {}) {
      if (spec.mode === "restore") {
        const file = spec.file || lastBackup && lastBackup.file || latestBackupFile(opts.artifactsDir || "");
        if (!file || !fs.existsSync(file)) throw new Error('\u6CA1\u6709\u53EF\u7528\u7684\u5B58\u50A8\u5907\u4EFD\uFF1A\u8BF7\u5148\u6267\u884C {action:"storage", storageMode:"backup"}');
        const data = readBackupFile(file);
        const res2 = await evalJSON(driver, STORAGE_EXPR({ mode: "restore", data }));
        return { ...res2, restoredFrom: file, count: Object.keys(data).length };
      }
      const res = await evalJSON(driver, STORAGE_EXPR(spec));
      if (spec.mode === "backup" && res.ok && opts.artifactsDir) {
        const file = path.join(opts.artifactsDir, "traces", `storage-backup-${stamp()}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(res.data, null, 2));
        lastBackup = { file, data: res.data, count: res.count };
        res.file = file;
      }
      return res;
    }
    var LEAK_INSTALL = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = {})
  if (S.leak) return JSON.stringify({ ok: true, installed: true, already: true })
  if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'no wx' })
  const L = (S.leak = { listeners: {}, onCalls: {}, pendingTimeouts: new Set(), pendingIntervals: new Set(), orig: {}, patched: [], failed: [] })
  for (const name of Object.keys(wx)) {
    if (!/^o(n|ff)[A-Z]/.test(name)) continue
    let orig
    try { orig = wx[name] } catch (e) { continue }
    if (typeof orig !== 'function') continue
    // \u6CE8\u610F offXxx \u4E5F\u4EE5 on \u5F00\u5934\uFF0C\u5FC5\u987B\u5148\u5224\u65AD off
    const isOn = !/^off[A-Z]/.test(name)
    const base = name.slice(isOn ? 2 : 3)
    L.orig[name] = orig
    try {
      wx[name] = function () {
        L.onCalls[name] = (L.onCalls[name] || 0) + 1
        L.listeners[base] = Math.max(0, (L.listeners[base] || 0) + (isOn ? 1 : -1))
        return orig.apply(this, arguments)
      }
      L.patched.push(name)
    } catch (e) { L.failed.push(name) }
  }
  const _st = setTimeout, _si = setInterval, _ct = clearTimeout, _ci = clearInterval
  const timers = {
    setTimeout: function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      const id = _st(function () { L.pendingTimeouts.delete(id); fn.apply(null, args) }, ms)
      L.pendingTimeouts.add(id)
      return id
    },
    setInterval: function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      const id = _si(function () { fn.apply(null, args) }, ms)
      L.pendingIntervals.add(id)
      return id
    },
    clearTimeout: function (id) { L.pendingTimeouts.delete(id); _ct(id) },
    clearInterval: function (id) { L.pendingIntervals.delete(id); _ci(id) }
  }
  // \u9875\u9762\u52A0\u8F7D\u524D\u5DF2\u7ECF\u6CE8\u518C\u7684\u5B9A\u65F6\u5668\u4E0D\u5728\u7EDF\u8BA1\u5185\uFF0C\u8BA1\u6570\u4ECE\u5B89\u88C5\u65F6\u523B\u5F00\u59CB
  for (const name of Object.keys(timers)) {
    L.orig[name] = root[name]
    try { root[name] = timers[name] } catch (e) { L.failed.push(name) }
    if (root[name] !== timers[name]) L.failed.push(name)
  }
  return JSON.stringify({ ok: true, installed: true, patched: L.patched.length, failed: L.failed })
})()`;
    var LEAK_READ = `(() => {
  ${ROOT_DECL}
  const L = root.__autoTestInject && root.__autoTestInject.leak
  if (!L) return JSON.stringify({ installed: false })
  const listeners = {}
  for (const k of Object.keys(L.listeners)) if (L.listeners[k] > 0) listeners[k] = L.listeners[k]
  return JSON.stringify({ installed: true, listeners, timers: { timeout: L.pendingTimeouts.size, interval: L.pendingIntervals.size } })
})()`;
    var LEAK_RESTORE = `(() => {
  ${ROOT_DECL}
  const L = root.__autoTestInject && root.__autoTestInject.leak
  if (!L) return JSON.stringify({ ok: true, restored: [] })
  const restored = []
  for (const n of L.patched) { try { wx[n] = L.orig[n]; restored.push(n) } catch (e) {} }
  for (const name of ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval']) {
    try { root[name] = L.orig[name] } catch (e) {}
  }
  root.__autoTestInject.leak = null
  return JSON.stringify({ ok: true, restored })
})()`;
    async function installLeakCounters(driver) {
      const res = await evalJSON(driver, LEAK_INSTALL);
      if (!res.ok) throw new Error("\u65E0\u6CD5\u5B89\u88C5\u6CC4\u6F0F\u8BA1\u6570: " + (res.reason || "\u672A\u77E5\u539F\u56E0"));
      return res;
    }
    async function readLeakCounters(driver) {
      return evalJSON(driver, LEAK_READ);
    }
    async function restoreLeakCounters(driver) {
      return evalJSON(driver, LEAK_RESTORE);
    }
    function diffLeakCounters(start2, end, threshold = 20) {
      const out = [];
      if (!start2 || !end || !start2.installed || !end.installed) return out;
      const names = /* @__PURE__ */ new Set([...Object.keys(start2.listeners), ...Object.keys(end.listeners)]);
      for (const n of names) {
        const growth = (end.listeners[n] || 0) - (start2.listeners[n] || 0);
        if (growth >= threshold) out.push({ kind: "listener", name: n, start: start2.listeners[n] || 0, end: end.listeners[n] || 0, growth });
      }
      for (const n of ["timeout", "interval"]) {
        const growth = (end.timers[n] || 0) - (start2.timers[n] || 0);
        if (growth >= threshold) out.push({ kind: "timer", name: n, start: start2.timers[n] || 0, end: end.timers[n] || 0, growth });
      }
      return out;
    }
    module2.exports = {
      patchWxApis,
      restoreWxApis,
      listCalls,
      clearCalls,
      sandboxSpec,
      SANDBOX,
      setClock,
      clockStatus,
      restoreClock,
      storageOp,
      deviceSpec,
      latestBackupFile,
      installLeakCounters,
      readLeakCounters,
      restoreLeakCounters,
      diffLeakCounters
    };
  }
});

// lib/soak.js
var require_soak = __commonJS({
  "lib/soak.js"(exports2, module2) {
    var { sleep } = require_driver();
    var { PerfSampler } = require_perf();
    var WARN_KINDS = /* @__PURE__ */ new Set(["consoleWarn"]);
    var ANOMALY_COOLDOWN_MS = 5e3;
    function round1(n) {
      return Math.round(n * 10) / 10;
    }
    async function runSoak(driver, opts = {}) {
      const seconds = opts.seconds ?? 60;
      const intervalMs = opts.intervalMs ?? 200;
      const sampleMs = opts.sampleMs ?? 2e3;
      const heapGrowPct = opts.heapGrowPct == null ? 25 : opts.heapGrowPct;
      const fpsDropPct = opts.fpsDropPct == null ? 30 : opts.fpsDropPct;
      const restartEveryMs = opts.restartEveryMs || 0;
      const fpsSource = opts.fpsSource || "auto";
      const restartMode = opts.restartMode || "reload";
      const restartX = opts.restartX;
      const restartY = opts.restartY;
      const tracer = opts.tracer || null;
      const perf = opts.perf || new PerfSampler(driver);
      const log = opts.onLog || (() => {
      });
      const anomalies = [];
      const warnings = [];
      const byKind = {};
      const lastAt = /* @__PURE__ */ new Map();
      const heaps = [];
      const fpsSamples = [];
      let leakStart = null;
      const leakSamples = [];
      const leakThreshold = opts.leakThreshold == null ? 50 : opts.leakThreshold;
      let lastFrame = null;
      let lastFrameAt = 0;
      let fpsSourceUsed = null;
      let stateFailures = 0;
      let restarts = 0;
      let restartFailures = 0;
      let lastRestartAt = 0;
      let lastSampleAt = 0;
      const t0 = Date.now();
      const deadline = t0 + seconds * 1e3;
      const recordAnomaly = (kind, detail = {}, force = false) => {
        const now = Date.now();
        if (!force && now - (lastAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null;
        lastAt.set(kind, now);
        const ev = { t: (/* @__PURE__ */ new Date()).toISOString(), at: (/* @__PURE__ */ new Date()).toISOString(), ...detail, kind };
        anomalies.push(ev);
        return ev;
      };
      const sampleHeap = async () => {
        try {
          const r = await driver.cdp.send("Performance.getMetrics", {}, 4e3);
          const map = {};
          for (const m of r && r.metrics || []) map[m.name] = m.value;
          const used = map.JSHeapUsedSize;
          if (typeof used === "number" && used > 0) heaps.push({ at: Date.now(), bytes: used });
        } catch (e) {
        }
      };
      try {
        await perf.start().catch(() => null);
        await driver.installRender().catch(() => null);
        const layout = await driver.layout();
        if (opts.leakCheck) {
          const inject = require_inject();
          await inject.installLeakCounters(driver).catch(() => null);
          leakStart = await inject.readLeakCounters(driver).catch(() => null);
        }
        log(`[soak] \u5F00\u59CB ${seconds}s\uFF0C\u5185\u5B58\u9608\u503C +${heapGrowPct}%\uFF0CFPS \u6765\u6E90 ${fpsSource}\uFF0C\u91CD\u542F\u65B9\u5F0F ${restartMode}`);
        while (Date.now() < deadline) {
          let state = null;
          try {
            state = await driver.state();
            stateFailures = 0;
          } catch (e) {
            stateFailures++;
            if (stateFailures >= 6) {
              recordAnomaly("state_unavailable", { brief: e.message });
              break;
            }
            await sleep(300);
            continue;
          }
          if (tracer) {
            let fresh = [];
            try {
              fresh = await tracer.sync();
            } catch (e) {
              fresh = [];
            }
            for (const ev of fresh) {
              if (WARN_KINDS.has(ev.kind) && !opts.strictWarnings) {
                warnings.push(ev);
                continue;
              }
              byKind[ev.kind] = (byKind[ev.kind] || 0) + 1;
              recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, at: ev.at }, true);
            }
          }
          try {
            await perf.sample(state);
          } catch (e) {
          }
          const now = Date.now();
          let frameValue = null;
          if (fpsSource === "probe") {
            if (state && state.render && typeof state.render.frames === "number") {
              frameValue = state.render.frames;
              fpsSourceUsed = "probe";
            }
          } else if (fpsSource === "databus") {
            if (state && typeof state.frame === "number") {
              frameValue = state.frame;
              fpsSourceUsed = "databus";
            }
          } else if (state && typeof state.frame === "number") {
            frameValue = state.frame;
            fpsSourceUsed = "databus";
          } else if (state && state.render && typeof state.render.frames === "number") {
            frameValue = state.render.frames;
            fpsSourceUsed = "probe";
          }
          if (frameValue === null && fpsSource !== "databus") {
            const rs = await driver.renderStats().catch(() => null);
            if (rs && rs.installed && typeof rs.frames === "number") {
              frameValue = rs.frames;
              fpsSourceUsed = "probe";
            }
          }
          if (frameValue !== null) {
            if (lastFrame !== null && frameValue > lastFrame) {
              const fps = (frameValue - lastFrame) * 1e3 / Math.max(1, now - lastFrameAt);
              if (fps > 0 && fps < 600) fpsSamples.push(round1(fps));
            }
            lastFrame = frameValue;
            lastFrameAt = now;
          }
          if (now - lastSampleAt >= sampleMs) {
            lastSampleAt = now;
            await sampleHeap();
            if (opts.leakCheck) {
              const c = await require_inject().readLeakCounters(driver).catch(() => null);
              if (c && c.installed) leakSamples.push({ at: now, ...c });
              else leakStart = null;
              if (c && c.installed && !leakStart) leakStart = c;
            }
          }
          if (restartEveryMs > 0 && now - lastRestartAt >= restartEveryMs) {
            lastRestartAt = now;
            try {
              if (restartMode === "tap") {
                const rx = restartX === void 0 ? layout.gameW / 2 : restartX;
                const ry = restartY === void 0 ? layout.gameH * 0.66 : restartY;
                await driver.tapGame(rx, ry);
                await sleep(800);
              } else {
                await driver.cdp.reload({ timeoutMs: 2e4 });
              }
              restarts += 1;
              const after = await driver.state();
              if (restartMode !== "tap" && (!after || after.hasGameGlobal === false)) {
                throw new Error("\u91CD\u542F\u540E\u65E0\u6CD5\u8BFB\u53D6\u6E38\u620F\u72B6\u6001");
              }
            } catch (e) {
              restartFailures += 1;
              recordAnomaly("restart_failed", { brief: "\u957F\u7A33\u671F\u95F4\u91CD\u542F\u5931\u8D25: " + e.message }, true);
            }
          }
          await sleep(intervalMs);
        }
      } catch (e) {
        recordAnomaly("fatal", { brief: e.message, stack: e.stack }, true);
      }
      const heapFirst = heaps.length ? heaps[0].bytes : null;
      const heapLast = heaps.length ? heaps[heaps.length - 1].bytes : null;
      const heapGrowthPct = heapFirst && heapLast != null ? round1((heapLast - heapFirst) / heapFirst * 100) : null;
      const heapIncreases = heaps.reduce((n, h, idx) => idx > 0 && h.bytes > heaps[idx - 1].bytes ? n + 1 : n, 0);
      const monotonicRatio = heaps.length > 1 ? heapIncreases / (heaps.length - 1) : 0;
      if (heapGrowthPct != null && heapGrowthPct > heapGrowPct) {
        recordAnomaly("soak_heap_growth", {
          brief: `\u5806\u5185\u5B58\u589E\u957F ${heapGrowthPct}%\uFF08\u9608\u503C ${heapGrowPct}%\uFF09`,
          heapFirstMB: round1(heapFirst / 1048576),
          heapLastMB: round1(heapLast / 1048576),
          monotonicRatio: round1(monotonicRatio)
        });
      }
      const fpsAvg = fpsSamples.length ? round1(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) : null;
      const fpsMin = fpsSamples.length ? Math.min(...fpsSamples) : null;
      let performance = { fpsAvg, fpsMin, fpsSamples: fpsSamples.length };
      try {
        const ps = perf.summary();
        performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg };
      } catch (e) {
      }
      if (fpsAvg != null && fpsAvg < 20) {
        recordAnomaly("soak_low_fps", { brief: `\u957F\u7A33\u5E73\u5747 FPS \u4EC5 ${fpsAvg}` }, true);
      }
      let listeners = null;
      if (opts.leakCheck) {
        const leakEnd = leakSamples.length ? leakSamples[leakSamples.length - 1] : null;
        const growth = leakStart && leakEnd ? require_inject().diffLeakCounters(leakStart, leakEnd, leakThreshold) : [];
        for (const g of growth) {
          recordAnomaly(
            "listener_leak",
            {
              ...g,
              brief: `${g.kind === "timer" ? "\u5B9A\u65F6\u5668" : "\u76D1\u542C\u5668"} ${g.name} \u957F\u7A33\u671F\u95F4\u51C0\u589E\u957F ${g.growth}\uFF08${g.start} \u2192 ${g.end}\uFF0C\u9608\u503C ${leakThreshold}\uFF09`
            },
            true
          );
        }
        listeners = { installed: !!leakStart, samples: leakSamples.length, start: leakStart ? leakStart.listeners : null, end: leakEnd ? leakEnd.listeners : null, growth };
        await require_inject().restoreLeakCounters(driver).catch(() => null);
      }
      return {
        at: (/* @__PURE__ */ new Date()).toISOString(),
        mode: "soak",
        durationMs: Date.now() - t0,
        samples: heaps.length,
        fpsSamples: fpsSamples.length,
        fpsSource: fpsSourceUsed || fpsSource,
        fpsAvg,
        fpsMin,
        heapFirstMB: heapFirst == null ? null : round1(heapFirst / 1048576),
        heapLastMB: heapLast == null ? null : round1(heapLast / 1048576),
        heapGrowthPct,
        heapMonotonicRatio: round1(monotonicRatio),
        leakSuspected: heapGrowthPct != null && heapGrowthPct > heapGrowPct || (listeners ? listeners.growth.length > 0 : false),
        listeners,
        thresholds: { heapGrowPct, fpsDropPct },
        errors: { count: anomalies.length, byKind },
        restarts,
        restartFailures,
        restartMode,
        warningCount: warnings.length,
        warnings: warnings.slice(0, 30),
        performance,
        anomalyCount: anomalies.length,
        anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
        anomalies,
        trace: tracer ? tracer.all() : []
      };
    }
    module2.exports = { runSoak };
  }
});

// lib/lifecycle.js
var require_lifecycle = __commonJS({
  "lib/lifecycle.js"(exports2, module2) {
    var { sleep } = require_driver();
    var { waitForTarget } = require_cdp();
    var INSTALL_LIFECYCLE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const L = G.__autoTestLifecycle || (G.__autoTestLifecycle = {
    installed: false,
    onHide: [], onShow: [], onMemoryWarning: [],
    onAudioInterruptionBegin: [], onAudioInterruptionEnd: [], onWindowResize: []
  })
  const LIFECYCLE_VERSION = 2
  if (L.installed && L.version === LIFECYCLE_VERSION) {
    return JSON.stringify({ ok: true, installed: true, counts: {
      hide: L.onHide.length, show: L.onShow.length, memory: L.onMemoryWarning.length
    } })
  }
  L.installed = true
  L.version = LIFECYCLE_VERSION
  const wrap = (name, key) => {
    try {
      if (typeof wx !== 'undefined' && typeof wx[name] === 'function') {
        const orig = wx[name]
        wx[name] = function (fn) {
          try {
            // \u5347\u7EA7\u91CD\u6CE8\u5165\u65F6\u907F\u514D\u540C\u4E00\u56DE\u8C03\u88AB\u591A\u5C42\u5305\u88C5\u91CD\u590D\u767B\u8BB0
            if (typeof fn === 'function' && L[key].indexOf(fn) < 0) L[key].push(fn)
          } catch (e) {}
          return orig.apply(wx, arguments)
        }
      }
    } catch (e) {}
  }
  wrap('onHide', 'onHide')
  wrap('onShow', 'onShow')
  wrap('onMemoryWarning', 'onMemoryWarning')
  wrap('onAudioInterruptionBegin', 'onAudioInterruptionBegin')
  wrap('onAudioInterruptionEnd', 'onAudioInterruptionEnd')
  wrap('onWindowResize', 'onWindowResize')
  return JSON.stringify({ ok: true, installed: true, counts: {
    hide: L.onHide.length, show: L.onShow.length, memory: L.onMemoryWarning.length
  } })
})()`;
    var EVENT_HOOKS = {
      hide: "onHide",
      show: "onShow",
      memoryWarning: "onMemoryWarning",
      audioInterruptionBegin: "onAudioInterruptionBegin",
      audioInterruptionEnd: "onAudioInterruptionEnd",
      windowResize: "onWindowResize"
    };
    var EVENT_ARG = {
      hide: "",
      show: "{}",
      memoryWarning: "{ level: 10 }",
      audioInterruptionBegin: "{}",
      audioInterruptionEnd: "{}",
      windowResize: "{ size: { windowWidth: 375, windowHeight: 667 } }"
    };
    function triggerExpr(key, argText) {
      return `(() => {
    const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
    const L = G && G.__autoTestLifecycle
    if (!L) return JSON.stringify({ ok: false, reason: '\u672A\u6CE8\u5165\u751F\u547D\u5468\u671F\u94A9\u5B50' })
    const arr = L['${key}'] || []
    let called = 0
    const errors = []
    for (const fn of arr) {
      try { fn(${argText}); called += 1 } catch (e) { errors.push(String((e && e.message) || e)) }
    }
    return JSON.stringify({ ok: true, called: called, total: arr.length, errors: errors })
  })()`;
    }
    function parseMaybe(value) {
      if (typeof value !== "string") return value;
      try {
        return JSON.parse(value);
      } catch (e) {
        return value;
      }
    }
    async function install(driver) {
      const raw = await driver.eval(INSTALL_LIFECYCLE_EXPR);
      return parseMaybe(raw) || { ok: false };
    }
    async function status(driver) {
      const raw = await driver.eval(`(() => {
    const L = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestLifecycle : null
    if (!L) return JSON.stringify({ installed: false })
    return JSON.stringify({
      installed: !!L.installed,
      counts: {
        hide: L.onHide.length, show: L.onShow.length,
        memory: L.onMemoryWarning.length,
        audioBegin: L.onAudioInterruptionBegin.length,
        audioEnd: L.onAudioInterruptionEnd.length,
        resize: L.onWindowResize.length
      }
    })
  })()`);
      return parseMaybe(raw) || { installed: false };
    }
    async function snapshot(driver) {
      let readable = true;
      let state = null;
      let hash = null;
      let mean = null;
      let std = null;
      try {
        state = await driver.state();
      } catch (e) {
        readable = false;
      }
      try {
        const shot = await driver.screenshot();
        const h = driver.screenHash(shot);
        hash = h.hash;
        mean = h.mean;
        std = h.std;
      } catch (e) {
      }
      return { readable, state, hash, mean, std };
    }
    async function trigger(driver, event, opts = {}) {
      const key = EVENT_HOOKS[event];
      if (!key) throw new Error("\u672A\u77E5\u751F\u547D\u5468\u671F\u4E8B\u4EF6: " + event + "\uFF08\u53EF\u9009 " + Object.keys(EVENT_HOOKS).join(" / ") + "\uFF09");
      await install(driver);
      const res = parseMaybe(await driver.eval(triggerExpr(key, EVENT_ARG[event]))) || { ok: false };
      await sleep(opts.settleMs == null ? 400 : opts.settleMs);
      const first = await snapshot(driver);
      await sleep(opts.observeMs == null ? 600 : opts.observeMs);
      const second = await snapshot(driver);
      const frame = (s) => {
        const st = s && s.state;
        if (!st) return null;
        if (typeof st.frame === "number") return st.frame;
        if (st.render && typeof st.render.frames === "number") return st.render.frames;
        return null;
      };
      const f1 = frame(first);
      const f2 = frame(second);
      const frameAdvanced = f1 != null && f2 != null ? f2 > f1 : null;
      const hashChanged = first.hash && second.hash ? first.hash !== second.hash : null;
      const blackScreen = second.mean != null && second.mean < 8 && second.std < 5;
      const anomalies = [];
      const at = (/* @__PURE__ */ new Date()).toISOString();
      if (!second.readable) {
        anomalies.push({ at, kind: "state_unavailable", brief: `\u751F\u547D\u5468\u671F ${event} \u540E\u65E0\u6CD5\u8BFB\u53D6\u6E38\u620F\u72B6\u6001` });
      }
      if (blackScreen) {
        anomalies.push({ at, kind: "black_screen", brief: `\u751F\u547D\u5468\u671F ${event} \u540E\u753B\u9762\u8FD1\u5168\u9ED1`, mean: +second.mean.toFixed(1), std: +second.std.toFixed(1) });
      }
      if (res.errors && res.errors.length) {
        anomalies.push({ at, kind: "lifecycle_issue", brief: `\u751F\u547D\u5468\u671F ${event} \u56DE\u8C03\u629B\u9519`, errors: res.errors.slice(0, 5) });
      }
      if (frameAdvanced === false && !second.state?.isGameOver) {
        anomalies.push({ at, kind: "lifecycle_issue", brief: `\u751F\u547D\u5468\u671F ${event} \u540E\u5E27\u53F7\u672A\u63A8\u8FDB`, frame: f2 });
      }
      return {
        event,
        simulated: true,
        called: res.called || 0,
        total: res.total || 0,
        errors: res.errors || [],
        health: {
          readable: second.readable,
          frameAdvanced,
          hashChanged,
          blackScreen,
          frame: f2,
          score: second.state ? second.state.score : null
        },
        verified: second.readable && !blackScreen,
        anomalyCount: anomalies.length,
        anomalies
      };
    }
    async function restart(driver, opts = {}) {
      const before = await snapshot(driver);
      const port = driver.port || 9222;
      let reloaded = false;
      try {
        await driver.cdp.reload({ timeoutMs: opts.timeoutMs || 8e3 });
        reloaded = true;
      } catch (e) {
      }
      if (!reloaded) {
        const target = await waitForTarget({ port, timeoutMs: opts.waitTargetMs || 12e3 });
        if (!target) {
          return {
            restarted: false,
            ok: false,
            recovered: false,
            restartUnsupported: true,
            error: "Page.reload \u540E\u6A21\u62DF\u5668\u9875\u9762\u672A\u6062\u590D",
            hint: "\u5F53\u524D\u5F00\u53D1\u8005\u5DE5\u5177\u7248\u672C\u91CD\u8F7D\u4F1A\u9500\u6BC1\u6A21\u62DF\u5668\u6E32\u67D3\u9875\u3002\u8BF7\u5728\u5F00\u53D1\u8005\u5DE5\u5177\u4E2D\u91CD\u65B0\u201C\u7F16\u8BD1\u201D\uFF0C\u7B49\u9996\u5C4F\u51FA\u73B0\u540E\u8C03\u7528 wxgame_attach\uFF1B\u6216\u6539\u7528 wxgame_tap \u70B9\u51FB\u6E38\u620F\u5185\u91CD\u5F00\u6309\u94AE\u9A8C\u8BC1\u6062\u590D\u3002",
            anomalyCount: 1,
            anomalies: [{ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "restart_failed", brief: "Page.reload \u540E\u6A21\u62DF\u5668\u9875\u9762\u672A\u6062\u590D" }]
          };
        }
        await driver.attach({ calibrate: false }).catch(() => null);
      }
      try {
        const after = await snapshot(driver);
        const healthy = after.readable && !(after.mean != null && after.mean < 8 && after.std < 5);
        const anomalies = healthy ? [] : [{ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "restart_failed", brief: "\u91CD\u542F\u540E\u72B6\u6001\u4E0D\u53EF\u8BFB\u6216\u753B\u9762\u5F02\u5E38" }];
        return {
          restarted: true,
          ok: healthy,
          recovered: healthy,
          before: before.state ? { frame: before.state.frame, score: before.state.score } : null,
          after: after.state ? { frame: after.state.frame, score: after.state.score } : null,
          anomalyCount: anomalies.length,
          anomalies
        };
      } catch (e) {
        return {
          restarted: false,
          ok: false,
          recovered: false,
          error: e.message,
          anomalyCount: 1,
          anomalies: [{ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "restart_failed", brief: "\u91CD\u542F\u5931\u8D25: " + e.message }]
        };
      }
    }
    module2.exports = { install, status, trigger, restart, snapshot, EVENT_HOOKS };
  }
});

// lib/preflight.js
var require_preflight = __commonJS({
  "lib/preflight.js"(exports2, module2) {
    var { sleep } = require_driver();
    var DEFAULT_APIS = [
      "getSystemInfoSync",
      "getWindowInfo",
      "createCanvas",
      "createImage",
      "createInnerAudioContext",
      "onTouchStart",
      "onTouchMove",
      "onTouchEnd",
      "request",
      "login",
      "getStorageSync",
      "setStorageSync",
      "onShow",
      "onHide",
      "onError"
    ];
    function parseMaybe(value) {
      if (typeof value !== "string") return value;
      try {
        return JSON.parse(value);
      } catch (e) {
        return value;
      }
    }
    function checkApisExpr(apis) {
      return `(() => {
    if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'wx \u672A\u5B9A\u4E49' })
    const names = ${JSON.stringify(apis)}
    const out = { ok: true, has: {}, missing: [] }
    for (const n of names) {
      const has = typeof wx[n] === 'function'
      out.has[n] = has
      if (!has) out.missing.push(n)
    }
    try { out.system = wx.getSystemInfoSync ? wx.getSystemInfoSync() : null } catch (e) { out.systemError = String((e && e.message) || e) }
    try { out.windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : null } catch (e) {}
    out.sdkVersion = (out.system && (out.system.SDKVersion || out.system.version)) || null
    out.platform = (out.system && out.system.platform) || null
    return JSON.stringify(out)
  })()`;
    }
    async function measureFirstFrame(driver, timeoutMs) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try {
          const s = await driver.state();
          const frames = s && typeof s.frame === "number" ? s.frame : s && s.render && typeof s.render.frames === "number" ? s.render.frames : null;
          if (frames !== null && frames > 0) {
            return { firstFrameMs: Date.now() - t0, frame: frames, source: typeof s.frame === "number" ? "databus" : "render" };
          }
        } catch (e) {
        }
        await sleep(100);
      }
      return { firstFrameMs: null, timeout: true };
    }
    async function measureFirstPaint(driver, timeoutMs) {
      let baseline = null;
      try {
        baseline = driver.screenHash(await driver.screenshot()).hash;
      } catch (e) {
        return { firstPaintMs: null, error: e.message };
      }
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        await sleep(120);
        try {
          const h = driver.screenHash(await driver.screenshot()).hash;
          if (h && h !== baseline) return { firstPaintMs: Date.now() - t0 };
        } catch (e) {
        }
      }
      return { firstPaintMs: null, timeout: true };
    }
    async function runPreflight(driver, opts = {}) {
      const apis = opts.apis || DEFAULT_APIS;
      const timeoutMs = opts.firstFrameTimeoutMs || 1e4;
      const slowMs = opts.slowStartMs || 5e3;
      const t0 = Date.now();
      let apiInfo = null;
      let apiError = null;
      try {
        apiInfo = parseMaybe(await driver.eval(checkApisExpr(apis))) || null;
      } catch (e) {
        apiError = e.message;
      }
      let layout = null;
      try {
        layout = await driver.layout({ refresh: true });
      } catch (e) {
        layout = null;
      }
      const firstFrame = await measureFirstFrame(driver, timeoutMs);
      let firstPaint = { firstPaintMs: null, skipped: true };
      if (firstFrame.firstFrameMs == null && opts.paintCheck !== false) {
        firstPaint = await measureFirstPaint(driver, Math.min(timeoutMs, 4e3));
      }
      const anomalies = [];
      const at = (/* @__PURE__ */ new Date()).toISOString();
      if (!apiInfo || apiInfo.ok === false) {
        anomalies.push({ at, kind: "preflight_missing_api", brief: "wx \u73AF\u5883\u4E0D\u53EF\u7528: " + (apiError || apiInfo && apiInfo.reason || "\u672A\u77E5\u539F\u56E0") });
      } else {
        if (apiInfo.missing && apiInfo.missing.length) {
          anomalies.push({
            at,
            kind: "preflight_missing_api",
            brief: "\u7F3A\u5C11\u5FC5\u9700 wx API: " + apiInfo.missing.join(", "),
            missing: apiInfo.missing,
            severity: "high"
          });
        }
        if (!apiInfo.sdkVersion) {
          anomalies.push({ at, kind: "preflight_missing_api", brief: "\u672A\u8BFB\u5230\u57FA\u7840\u5E93\u7248\u672C SDKVersion", severity: "medium" });
        }
        if (!apiInfo.windowInfo) {
          anomalies.push({ at, kind: "preflight_missing_api", brief: "wx.getWindowInfo \u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u6821\u9A8C\u7A97\u53E3\u5C3A\u5BF8/\u5B89\u5168\u533A", severity: "medium" });
        }
      }
      const bootMs = firstFrame.firstFrameMs != null ? firstFrame.firstFrameMs : firstPaint.firstPaintMs;
      if (bootMs != null && bootMs > slowMs) {
        anomalies.push({ at, kind: "preflight_slow_start", brief: `\u9996\u5E27\u8017\u65F6 ${bootMs}ms \u8D85\u8FC7 ${slowMs}ms`, bootMs, severity: "medium" });
      }
      return {
        at: (/* @__PURE__ */ new Date()).toISOString(),
        mode: "preflight",
        durationMs: Date.now() - t0,
        ok: anomalies.length === 0,
        apis: apiInfo ? { present: Object.keys(apiInfo.has || {}).filter((k) => apiInfo.has[k]), missing: apiInfo.missing || [] } : { present: [], missing: apis, error: apiError },
        sdkVersion: apiInfo ? apiInfo.sdkVersion : null,
        platform: apiInfo ? apiInfo.platform : null,
        system: apiInfo ? apiInfo.system : null,
        windowInfo: apiInfo ? apiInfo.windowInfo : null,
        layout: layout ? { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr } : null,
        firstFrameMs: firstFrame.firstFrameMs,
        firstPaintMs: firstPaint.firstPaintMs,
        bootMs,
        anomalyCount: anomalies.length,
        anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
        anomalies
      };
    }
    module2.exports = { runPreflight, DEFAULT_APIS };
  }
});

// lib/checkpoint.js
var require_checkpoint = __commonJS({
  "lib/checkpoint.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var { decode } = require_matcher();
    var { diffPng } = require_diff();
    function dirOf(driver) {
      return path.join(driver.artifactsDir, "baselines", "checkpoints");
    }
    function indexFile(driver) {
      return path.join(dirOf(driver), "index.json");
    }
    function loadIndex(driver) {
      try {
        const data = JSON.parse(fs.readFileSync(indexFile(driver), "utf8"));
        return data && data.items ? data : { version: 1, items: {} };
      } catch (e) {
        return { version: 1, items: {} };
      }
    }
    function saveIndex(driver, idx) {
      fs.mkdirSync(dirOf(driver), { recursive: true });
      fs.writeFileSync(indexFile(driver), JSON.stringify(idx, null, 2));
    }
    function safeName(name) {
      const n = String(name || "").replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
      return n || "checkpoint";
    }
    function stamp() {
      const d = /* @__PURE__ */ new Date();
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    async function save(driver, name, opts = {}) {
      const n = safeName(name);
      const buf = await driver.screenshot({ clip: opts.clip });
      const png = decode(buf);
      const file = path.join(dirOf(driver), n + ".png");
      fs.mkdirSync(dirOf(driver), { recursive: true });
      fs.writeFileSync(file, buf);
      const layout = await driver.layout();
      const idx = loadIndex(driver);
      idx.items[n] = {
        name: n,
        file,
        at: (/* @__PURE__ */ new Date()).toISOString(),
        width: png.width,
        height: png.height,
        layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
        clip: opts.clip || null
      };
      saveIndex(driver, idx);
      return { saved: true, name: n, file, width: png.width, height: png.height, bytes: buf.length };
    }
    async function compare(driver, name, opts = {}) {
      const n = safeName(name);
      const idx = loadIndex(driver);
      const item = idx.items[n];
      if (!item) throw new Error("\u68C0\u67E5\u70B9\u4E0D\u5B58\u5728: " + n + "\uFF08\u5148\u7528 action=save \u521B\u5EFA\uFF09");
      const baseBuf = fs.readFileSync(item.file);
      const cur = await driver.screenshot({ clip: opts.clip || item.clip });
      const threshold = opts.threshold === void 0 ? 24 : opts.threshold;
      const ratioThreshold = opts.ratioThreshold === void 0 ? 5e-3 : opts.ratioThreshold;
      const diff = diffPng(baseBuf, cur, threshold);
      let diffFile = null;
      if (diff.diffBuffer) {
        diffFile = driver.saveArtifact(`diffs/checkpoint-diff-${n}-${stamp()}.png`, diff.diffBuffer);
      }
      const passed = !diff.sizeMismatch && diff.diffRatio <= ratioThreshold;
      return {
        name: n,
        passed,
        baselineFile: item.file,
        baselineAt: item.at,
        ratioThreshold,
        threshold,
        ...diff,
        diffBuffer: void 0,
        diffFile
      };
    }
    function list(driver) {
      const idx = loadIndex(driver);
      const items = Object.values(idx.items || {}).sort((a, b) => String(b.at).localeCompare(String(a.at)));
      return { count: items.length, dir: dirOf(driver), items };
    }
    module2.exports = { save, compare, list, safeName };
  }
});

// lib/emulate.js
var require_emulate = __commonJS({
  "lib/emulate.js"(exports2, module2) {
    var { sleep } = require_driver();
    var SYSINFO_APIS = ["getSystemInfoSync", "getWindowInfo", "getSystemInfo"];
    var SYSINFO_INSTALL = (m) => `(() => {
  const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal
  if (typeof wx === 'undefined' || typeof wx.getSystemInfoSync !== 'function') return JSON.stringify({ ok: false, reason: 'no wx' })
  const S = root.__autoTestInject || (root.__autoTestInject = { orig: {}, patched: [], calls: [] })
  S.orig = S.orig || {}
  S.patched = S.patched || []
  const m = ${JSON.stringify(m)}
  const merge = (info) => {
    if (!info || typeof info !== 'object') return info
    const out = Object.assign({}, info, {
      windowWidth: m.width, windowHeight: m.height,
      screenWidth: m.width, screenHeight: m.height, pixelRatio: m.dpr
    })
    const sa = info.safeArea
    if (sa && typeof sa === 'object') {
      // \u4FDD\u7559\u539F\u6765\u7684\u4E0A\u4E0B\u5DE6\u53F3\u5185\u7F29\u8DDD\u79BB\uFF0C\u6309\u65B0\u7A97\u53E3\u5C3A\u5BF8\u91CD\u7B97\u5B89\u5168\u533A\u77E9\u5F62
      const bottomInset = Math.max(0, (info.windowHeight || m.height) - sa.bottom)
      const rightInset = Math.max(0, (info.windowWidth || m.width) - sa.right)
      out.safeArea = Object.assign({}, sa, {
        right: Math.max(sa.left, m.width - rightInset),
        bottom: Math.max(sa.top, m.height - bottomInset),
        width: m.width - sa.left - rightInset,
        height: m.height - sa.top - bottomInset
      })
    }
    return out
  }
  const patched = []
  const failed = []
  for (const name of ${JSON.stringify(SYSINFO_APIS)}) {
    if (typeof wx[name] !== 'function') continue
    // \u91CD\u590D\u540C\u6B65\u65F6\u5148\u5378\u6389\u4E0A\u4E00\u5C42\u5305\u88C5\uFF0C\u4FDD\u8BC1 wrapper \u91CC\u59CB\u7EC8\u662F\u539F\u59CB\u5B9E\u73B0
    if (S.patched.indexOf(name) >= 0) { wx[name] = S.orig[name]; S.patched.splice(S.patched.indexOf(name), 1) }
    const orig = wx[name]
    let wrapper
    if (name === 'getSystemInfo') {
      wrapper = function (opt) {
        const o = opt && typeof opt === 'object' ? opt : {}
        const w = Object.assign({}, o)
        if (typeof o.success === 'function') w.success = (res) => o.success(merge(res))
        if (typeof o.complete === 'function') w.complete = (res) => o.complete(merge(res))
        return orig.call(wx, w)
      }
    } else {
      wrapper = function () { return merge(orig.apply(wx, arguments)) }
    }
    try {
      wx[name] = wrapper
      if (wx[name] === wrapper) { S.orig[name] = orig; S.patched.push(name); patched.push(name) } else failed.push(name)
    } catch (e) { failed.push(name) }
  }
  return JSON.stringify({ ok: patched.length > 0, patched, failed })
})()`;
    async function syncSysInfo(driver, metrics) {
      const raw = await driver.eval(SYSINFO_INSTALL({ width: Math.round(metrics.width), height: Math.round(metrics.height), dpr: metrics.dpr }));
      return typeof raw === "string" ? JSON.parse(raw) : raw;
    }
    async function restoreSysInfo(driver) {
      return driver.eval(`(() => {
    const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal
    const S = root.__autoTestInject
    if (!S || typeof wx === 'undefined') return JSON.stringify({ restored: [] })
    const restored = []
    for (const name of ${JSON.stringify(SYSINFO_APIS)}) {
      const i = S.patched.indexOf(name)
      if (i < 0) continue
      try { wx[name] = S.orig[name]; restored.push(name) } catch (e) {}
      S.patched.splice(i, 1)
    }
    return JSON.stringify({ restored })
  })()`);
    }
    var PRESETS = {
      iphone6: { width: 375, height: 667, dpr: 2, mobile: true },
      iphone12: { width: 390, height: 844, dpr: 3, mobile: true },
      iphone14promax: { width: 430, height: 932, dpr: 3, mobile: true },
      pixel: { width: 412, height: 915, dpr: 2.625, mobile: true },
      ipad: { width: 768, height: 1024, dpr: 2, mobile: true },
      small: { width: 320, height: 568, dpr: 2, mobile: true },
      // 横屏：宽度大于高度，覆盖横版跑酷/射击/卡牌等玩法
      iphone12_landscape: { width: 844, height: 390, dpr: 3, mobile: true },
      iphone14promax_landscape: { width: 932, height: 430, dpr: 3, mobile: true },
      pixel_landscape: { width: 915, height: 412, dpr: 2.625, mobile: true },
      ipad_landscape: { width: 1024, height: 768, dpr: 2, mobile: true },
      small_landscape: { width: 568, height: 320, dpr: 2, mobile: true }
    };
    async function apply(driver, opts = {}) {
      const preset = opts.preset ? PRESETS[String(opts.preset).toLowerCase()] : null;
      if (opts.preset && !preset) {
        throw new Error("\u672A\u77E5\u9884\u8BBE: " + opts.preset + "\uFF08\u53EF\u9009 " + Object.keys(PRESETS).join(" / ") + "\uFF09");
      }
      const m = {
        width: opts.width || preset && preset.width || 375,
        height: opts.height || preset && preset.height || 667,
        dpr: opts.dpr || preset && preset.dpr || 2,
        mobile: opts.mobile === void 0 ? preset ? preset.mobile : true : !!opts.mobile
      };
      await driver.cdp.send("Emulation.setDeviceMetricsOverride", {
        width: Math.round(m.width),
        height: Math.round(m.height),
        deviceScaleFactor: m.dpr,
        mobile: m.mobile,
        screenWidth: Math.round(m.width),
        screenHeight: Math.round(m.height)
      });
      await sleep(opts.settleMs || 400);
      await driver.installProbe().catch(() => null);
      const calibrated = await driver.calibrate().catch(() => null);
      const layout = await driver.layout({ refresh: true });
      let hash = null;
      try {
        const shot = await driver.screenshot();
        const h = driver.screenHash(shot);
        hash = { hash: h.hash, mean: h.mean, std: h.std };
      } catch (e) {
        hash = null;
      }
      const anomalies = [];
      const sys = await syncSysInfo(driver, m).catch((e) => ({ ok: false, error: e.message }));
      if (sys && !sys.ok && !sys.error) anomalies.push({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "sysinfo_unsynced", brief: "wx \u7684\u7CFB\u7EDF\u4FE1\u606F\u63A5\u53E3\u4E0D\u53EF\u7528\uFF0C\u8BBE\u5907\u6A21\u62DF\u7684\u5C3A\u5BF8\u6CA1\u6709\u540C\u6B65\u5230 wx API" });
      if (sys && sys.failed && sys.failed.length) anomalies.push({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "sysinfo_unsynced", brief: "wx \u7CFB\u7EDF\u4FE1\u606F\u63A5\u53E3\u4E0D\u53EF\u5199\uFF0C\u672A\u540C\u6B65\uFF1A" + sys.failed.join(" / ") });
      if (hash && hash.mean != null && hash.mean < 8 && hash.std < 5) {
        anomalies.push({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "black_screen", brief: `\u5207\u6362\u5230 ${m.width}x${m.height} \u540E\u753B\u9762\u8FD1\u5168\u9ED1`, mean: +hash.mean.toFixed(1), std: +hash.std.toFixed(1) });
      }
      if (layout.gameW <= 0 || layout.gameH <= 0) {
        anomalies.push({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "emulate_layout_issue", brief: "\u65E0\u6CD5\u8BFB\u53D6\u753B\u5E03\u5C3A\u5BF8" });
      }
      return {
        applied: true,
        metrics: m,
        preset: opts.preset || null,
        layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
        touchOffset: { x: layout.offsetX, y: layout.offsetY },
        calibrated: !!calibrated,
        screen: hash,
        sysInfo: sys && sys.patched ? { patched: sys.patched, failed: sys.failed || [] } : sys,
        anomalyCount: anomalies.length,
        anomalies
      };
    }
    async function restore(driver) {
      await restoreSysInfo(driver).catch(() => null);
      await driver.cdp.send("Emulation.clearDeviceMetricsOverride");
      await sleep(300);
      await driver.installProbe().catch(() => null);
      const calibrated = await driver.calibrate().catch(() => null);
      const layout = await driver.layout({ refresh: true });
      return {
        restored: true,
        layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
        touchOffset: { x: layout.offsetX, y: layout.offsetY },
        calibrated: !!calibrated
      };
    }
    function info(driver) {
      return { presets: PRESETS };
    }
    async function safeArea(driver, opts = {}) {
      const raw = await driver.eval(`(() => {
    const r = (f) => { try { return f() } catch (e) { return null } }
    const info = r(() => (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()))
    // \u5C0F\u6E38\u620F\u8FD0\u884C\u65F6\u7684 document \u662F\u9002\u914D\u5C42\uFF0C\u6CA1\u6709 querySelector\uFF1B\u4E3B\u753B\u5E03\u8981\u4ECE GameGlobal.canvas / canvas \u53D6
    const c = r(() => (typeof GameGlobal !== 'undefined' && GameGlobal.canvas) || (typeof canvas !== 'undefined' ? canvas : null))
    const rect = c && c.getBoundingClientRect ? r(() => c.getBoundingClientRect()) : null
    return JSON.stringify({
      menuButton: r(() => wx.getMenuButtonBoundingClientRect()),
      window: info ? {
        windowWidth: info.windowWidth, windowHeight: info.windowHeight,
        screenWidth: info.screenWidth, screenHeight: info.screenHeight,
        pixelRatio: info.pixelRatio, statusBarHeight: info.statusBarHeight, safeArea: info.safeArea
      } : null,
      canvas: c ? {
        left: rect ? rect.left : 0,
        top: rect ? rect.top : 0,
        width: rect ? rect.width : c.width,
        height: rect ? rect.height : c.height
      } : null,
      // \u5C0F\u6E38\u620F\u4E0A\u4E0B\u6587\u91CC\u7684 innerWidth / innerHeight \u6052\u4E3A 1\uFF0C\u5B9E\u9645\u89C6\u53E3\u4EE5\u753B\u5E03\u7684\u9875\u9762\u5C3A\u5BF8\u4E3A\u51C6
      inner: c && rect && rect.width > 1 ? { width: rect.width, height: rect.height } : { width: innerWidth, height: innerHeight }
    })
  })()`);
      const info2 = typeof raw === "string" ? JSON.parse(raw) : raw;
      const c = info2.canvas;
      let toGame = null;
      if (c && c.width > 0 && c.height > 0) {
        const L = await driver.layout({ refresh: true });
        const sx = L.gameW / c.width;
        const sy = L.gameH / c.height;
        toGame = (r) => ({ x: (r.left - c.left) * sx, y: (r.top - c.top) * sy, w: r.width * sx, h: r.height * sy });
      }
      const round = (r) => r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 10) / 10])) : null;
      const menuGame = info2.menuButton && toGame ? round(toGame(info2.menuButton)) : null;
      const checks = [];
      const anomalies = [];
      if (info2.window && (Math.abs(info2.window.windowWidth - info2.inner.width) > 2 || Math.abs(info2.window.windowHeight - info2.inner.height) > 2)) {
        checks.push({
          level: "warn",
          brief: `wx \u4E0A\u62A5\u7A97\u53E3 ${info2.window.windowWidth}x${info2.window.windowHeight} \u4E0E\u5B9E\u9645\u89C6\u53E3 ${info2.inner.width}x${info2.inner.height} \u4E0D\u4E00\u81F4\uFF08\u8BBE\u5907\u6A21\u62DF\u7684\u5C3A\u5BF8\u6CA1\u6709\u540C\u6B65\u5230 wx API\uFF09`
        });
      }
      const sa = info2.window && info2.window.safeArea;
      const insets = sa && info2.window ? {
        top: sa.top,
        bottom: Math.max(0, info2.window.windowHeight - sa.bottom),
        left: sa.left,
        right: Math.max(0, info2.window.windowWidth - sa.right)
      } : null;
      for (const el of opts.elements || []) {
        if (!menuGame || typeof el.x !== "number") continue;
        const overlap = el.x < menuGame.x + menuGame.w && el.x + (el.w || 0) > menuGame.x && el.y < menuGame.y + menuGame.h && el.y + (el.h || 0) > menuGame.y;
        if (overlap) {
          const brief = `\u5143\u7D20 ${el.name || `(${el.x},${el.y})`} \u4E0E\u80F6\u56CA\u6309\u94AE\u533A\u57DF\u91CD\u53E0\uFF0C\u5728\u5218\u6D77\u5C4F\u4E0A\u4F1A\u88AB\u906E\u6321`;
          anomalies.push({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "safe_area_overlap", brief });
        }
        checks.push({ level: overlap ? "error" : "ok", name: el.name || null, overlap: !!overlap });
      }
      return {
        menuButton: { page: round(info2.menuButton), game: menuGame },
        safeArea: round(sa),
        insets,
        window: info2.window,
        viewport: info2.inner,
        canvas: c,
        checks,
        anomalyCount: anomalies.length,
        anomalies
      };
    }
    async function rotate(driver, opts = {}) {
      const before = await driver.layout({ refresh: true });
      const target = opts.preset ? PRESETS[String(opts.preset).toLowerCase()] : { width: before.gameH, height: before.gameW, dpr: before.dpr };
      if (!target) throw new Error("\u672A\u77E5\u9884\u8BBE: " + opts.preset + "\uFF08\u53EF\u9009 " + Object.keys(PRESETS).join(" / ") + "\uFF09");
      const applied = await apply(driver, { ...target, settleMs: opts.settleMs });
      const lifecycle = require_lifecycle();
      const resize = lifecycle.trigger(driver, "windowResize", { settleMs: 0, observeMs: 200 }).catch((e) => ({ ok: false, error: e.message }));
      let checkpointResult = null;
      if (opts.checkpoint) {
        checkpointResult = await require_checkpoint().compare(driver, opts.checkpoint).catch((e) => ({ passed: false, error: e.message }));
      }
      return {
        rotated: true,
        from: { gameW: before.gameW, gameH: before.gameH },
        metrics: applied.metrics,
        layout: applied.layout,
        touchOffset: applied.touchOffset,
        resizeEvent: await resize,
        checkpoint: checkpointResult,
        anomalyCount: applied.anomalyCount,
        anomalies: applied.anomalies
      };
    }
    module2.exports = { apply, restore, info, safeArea, rotate, syncSysInfo, restoreSysInfo, PRESETS };
  }
});

// lib/screencast.js
var require_screencast = __commonJS({
  "lib/screencast.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    var Screencast = class {
      constructor(driver, opts = {}) {
        this.driver = driver;
        this.everyNthFrame = opts.everyNthFrame || 2;
        this.quality = opts.quality || 40;
        this.maxFrames = opts.maxFrames || 1200;
        this.frames = [];
        this.running = false;
        this.dir = path.join(driver.artifactsDir, "screencast", stamp());
        this._off = null;
        this._subsampling = 1;
      }
      async start() {
        const cdp = this.driver.cdp;
        let width = 414;
        let height = 736;
        try {
          const L = await this.driver.layout({ refresh: true });
          width = L.gameW;
          height = L.gameH;
        } catch (e) {
        }
        this._off = cdp.on("Page.screencastFrame", (p) => this._onFrame(p));
        await cdp.send("Page.startScreencast", {
          format: "jpeg",
          quality: this.quality,
          maxWidth: Math.round(width),
          maxHeight: Math.round(height),
          everyNthFrame: this.everyNthFrame
        });
        this.running = true;
        this.startedAt = Date.now();
        return { started: true, dir: this.dir };
      }
      _onFrame(p) {
        if (!this.running || !p || !p.data) return;
        try {
          cdpSend(this.driver, "Page.screencastFrameAck", { sessionId: p.sessionId });
        } catch (e) {
        }
        this._counter = (this._counter || 0) + 1;
        if (this._counter % this._subsampling !== 0) return;
        this.frames.push({
          t: Date.now(),
          ts: p.metadata ? p.metadata.timestamp : null,
          buf: Buffer.from(p.data, "base64"),
          label: null
        });
        if (this.frames.length > this.maxFrames) {
          this.frames = this.frames.filter((_, i) => i % 2 === 0);
          this._subsampling *= 2;
        }
      }
      // 给最近一帧打标签（标记某个操作或异常时刻）
      mark(label) {
        const f = this.frames[this.frames.length - 1];
        if (f && !f.label) f.label = label;
        return f ? f.t : null;
      }
      // 停止录制并挑关键帧落盘
      // marks: [{ t, kind }]，取离每个时刻最近的一帧作为关键帧
      async stop({ marks = [], keyframeEveryMs = 2e3, maxKeyframes = 12, keepAll = false } = {}) {
        this.running = false;
        if (this._off) this._off();
        try {
          await this.driver.cdp.send("Page.stopScreencast");
        } catch (e) {
        }
        if (!this.frames.length) {
          return { recorded: false, reason: "\u672A\u6536\u5230\u4EFB\u4F55\u5F55\u5C4F\u5E27\uFF08\u5F53\u524D\u5185\u6838\u53EF\u80FD\u4E0D\u652F\u6301 Page.startScreencast\uFF09", frameCount: 0, keyframes: [] };
        }
        fs.mkdirSync(this.dir, { recursive: true });
        const picks = /* @__PURE__ */ new Map();
        let lastPick = -Infinity;
        this.frames.forEach((f, i) => {
          if (f.t - lastPick >= keyframeEveryMs) {
            picks.set(i, f.label || `t+${Math.round((f.t - this.startedAt) / 100) / 10}s`);
            lastPick = f.t;
          }
        });
        const markedIdx = /* @__PURE__ */ new Set();
        for (const m of marks) {
          let best = -1;
          let bestD = Infinity;
          this.frames.forEach((f, i) => {
            const d = Math.abs(f.t - m.t);
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          });
          if (best >= 0) {
            picks.set(best, m.kind || m.label || "mark");
            markedIdx.add(best);
          }
        }
        const entries = Array.from(picks.entries()).map(([i, label]) => ({ i, label, marked: markedIdx.has(i) }));
        const limit = Math.max(1, maxKeyframes);
        const ordered = entries.filter((e) => e.marked).concat(entries.filter((e) => !e.marked).slice(0, Math.max(0, limit - markedIdx.size))).sort((a, b) => a.i - b.i);
        const keyframes = [];
        if (keepAll) {
          this.frames.forEach((f, i) => {
            const file = path.join(this.dir, `frame-${String(i).padStart(5, "0")}.jpg`);
            fs.writeFileSync(file, f.buf);
          });
        }
        for (const e of ordered) {
          const { i, label } = e;
          const f = this.frames[i];
          const file = path.join(this.dir, `key-${String(keyframes.length).padStart(3, "0")}.jpg`);
          fs.writeFileSync(file, f.buf);
          keyframes.push({ file, t: f.t, at: new Date(f.t).toISOString(), offsetMs: f.t - this.startedAt, label });
        }
        const indexFile = path.join(this.dir, "index.json");
        fs.writeFileSync(
          indexFile,
          JSON.stringify(
            {
              startedAt: new Date(this.startedAt).toISOString(),
              frameCount: this.frames.length,
              durationMs: this.frames[this.frames.length - 1].t - this.startedAt,
              keepAll,
              keyframes
            },
            null,
            2
          )
        );
        const out = {
          recorded: true,
          dir: this.dir,
          indexFile,
          frameCount: this.frames.length,
          durationMs: this.frames[this.frames.length - 1].t - this.startedAt,
          keyframes
        };
        this.frames = [];
        return out;
      }
    };
    function cdpSend(driver, method, params) {
      driver.cdp.send(method, params).catch(() => null);
    }
    async function wrap(driver, opts, fn) {
      if (!opts || !opts.screencast) return fn();
      const sc = opts.screencast === true ? {} : opts.screencast;
      const cast = new Screencast(driver, sc);
      await cast.start().catch((e) => ({ started: false, error: e.message }));
      let result;
      try {
        result = await fn((label) => cast.mark(label));
      } finally {
        const summary = result && result.summary ? result.summary : result;
        const marks = (summary && summary.anomalies || []).filter((a) => a && (a.t || a.at)).map((a) => ({ t: typeof a.t === "number" ? a.t : Date.parse(a.at) || Date.now(), kind: a.kind })).slice(0, 20);
        const castOut = await cast.stop({ marks, ...sc || {} });
        if (result && typeof result === "object") result.screencast = castOut;
      }
      return result;
    }
    module2.exports = { Screencast, wrap };
  }
});

// lib/archive.js
var require_archive = __commonJS({
  "lib/archive.js"(exports2, module2) {
    var path = require("path");
    var { closeProjectWindows } = require_cdp();
    var STORAGE_FLUSH_MS = 1e4;
    var DEFAULT_SAVES = [
      { name: "\u7A7A\u5B58\u6863", clear: true },
      { name: "\u635F\u574F\u7684\u5B58\u6863", corrupt: true }
    ];
    async function storageMatrix(deps, opts = {}) {
      const saves = Array.isArray(opts.saves) && opts.saves.length ? opts.saves : DEFAULT_SAVES;
      const each = Array.isArray(opts.each) ? opts.each : [];
      const reload = opts.reload !== false;
      const backup = await deps.backup();
      const rows = [];
      try {
        for (const save of saves) {
          const row = { name: save && save.name || "\u672A\u547D\u540D\u5B58\u6863", ok: false, anomalies: [], steps: null };
          try {
            await deps.reset();
            await deps.apply(save);
            if (reload) await new Promise((r) => setTimeout(r, STORAGE_FLUSH_MS));
            row.anomalies = await deps.anomalies(async () => {
              if (reload) await deps.restart();
              if (each.length) {
                const r = await deps.run(each);
                const bad = Array.isArray(r.failed) ? r.failed : r.ok === false ? (r.results || []).filter((x) => x.ok === false) : [];
                row.steps = { total: r.steps, passed: (r.results || []).filter((x) => x.ok !== false).length, failed: bad.length };
                row.values = (r.results || []).map((x) => x.value).filter((v) => v !== void 0);
                if (bad.length) row.failed = bad[0].message || bad[0].error || `\u6B65\u9AA4 ${bad[0].i + 1} \u5931\u8D25`;
              }
            });
            row.ok = !row.anomalies.length && (!row.steps || row.steps.failed === 0);
          } catch (e) {
            row.error = String(e && e.message || e);
          }
          row.screenshot = await deps.shot(row.name, rows.length).catch(() => null);
          rows.push(row);
        }
      } finally {
        await deps.reset().catch(() => null);
        if (reload) await new Promise((r) => setTimeout(r, STORAGE_FLUSH_MS));
        if (reload) await deps.restart().catch(() => null);
      }
      const failed = rows.filter((r) => !r.ok).length;
      return {
        mode: "matrix",
        ok: failed === 0,
        backup: backup.restoredFrom || backup.file || null,
        restarted: reload,
        total: rows.length,
        passed: rows.length - failed,
        failed,
        saves: rows
      };
    }
    var CLI = process.env.WECHAT_DEVTOOLS_CLI || "/Applications/wechatwebdevtools.app/Contents/MacOS/cli";
    var runCli = (args) => new Promise((resolve, reject) => {
      const { execFile } = require("child_process");
      execFile(CLI, args, { timeout: 9e4 }, (err, stdout, stderr) => {
        if (err) reject(new Error(`\u5F00\u53D1\u8005\u5DE5\u5177\u547D\u4EE4\u5931\u8D25\uFF08${args.join(" ")}\uFF09: ${(stderr || stdout || err.message || "").toString().slice(0, 200)}`));
        else resolve((stdout || "").toString().trim().slice(-200));
      });
    });
    async function devtoolsRestart(projectRoot, port = 9222) {
      if (!projectRoot) throw new Error("\u4E0D\u77E5\u9053\u5DE5\u7A0B\u76EE\u5F55\uFF0C\u65E0\u6CD5\u901A\u8FC7\u5F00\u53D1\u8005\u5DE5\u5177\u91CD\u542F\u6E38\u620F");
      await runCli(["close", "--project", projectRoot]).catch(() => null);
      await new Promise((r) => setTimeout(r, 2e3));
      await closeProjectWindows(projectRoot, { port });
      await new Promise((r) => setTimeout(r, 1e3));
      await runCli(["open", "--project", projectRoot]);
    }
    module2.exports = { storageMatrix, DEFAULT_SAVES, devtoolsRestart };
  }
});

// lib/nodes.js
var require_nodes = __commonJS({
  "lib/nodes.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var MAX_NODES = 4e3;
    var MAX_DEPTH = 32;
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    function parseMaybeJSON(raw) {
      if (raw == null) return null;
      if (typeof raw === "object") return raw;
      try {
        return JSON.parse(String(raw));
      } catch (e) {
        return null;
      }
    }
    var ADAPTER_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  let budget = ${MAX_NODES}

  // \u5F15\u64CE\u8BBE\u8BA1\u5750\u6807 \u2192 canvas CSS\uFF08\u6E38\u620F\u5750\u6807\uFF09\u7684\u7EDF\u4E00\u7F29\u653E\uFF1Acanvas CSS \u5BBD / \u5F15\u64CE\u53EF\u89C1\u533A\u5BBD
  // \u5F15\u64CE\u81EA\u7BA1 DPR \u65F6\u8BBE\u8BA1\u7A7A\u95F4\u4E0E\u89E6\u63A7\u7A7A\u95F4\u4E0D\u540C\uFF08\u5982 Cocos 750 \u8BBE\u8BA1 \xD7 390 CSS\uFF09\uFF0C\u4E0D\u6362\u7B97\u70B9\u51FB\u4F1A\u504F\u4E00\u500D
  const cssScaleOf = (designW) => {
    try {
      const c = (typeof canvas !== 'undefined' && canvas) || (G && G.canvas) || null
      const r = c && c.getBoundingClientRect ? c.getBoundingClientRect() : null
      const w = r && Number(r.width) > 0 ? Number(r.width) : ((typeof window !== 'undefined' && window.innerWidth) || 0)
      if (designW > 0 && w > 0) return w / designW
    } catch (e) {}
    return 1
  }

  // \u901A\u7528\u7C7B\u578B\u63A8\u65AD\uFF1A\u4ECE\u7EC4\u4EF6/\u7C7B\u540D\u91CC\u6311\u51FA\u8BED\u4E49 type
  const pickType = (names) => {
    const s = (names || []).join(' ').toLowerCase()
    if (/button/.test(s)) return 'button'
    if (/scrollview|scroller/.test(s)) return 'scrollView'
    if (/editbox|input|textfield/.test(s)) return 'editBox'
    if (/toggle|checkbox/.test(s)) return 'toggle'
    if (/label|text/.test(s)) return 'label'
    if (/sprite|image|bitmap/.test(s)) return 'sprite'
    return null
  }

  // Cocos Creator 2.x / 3.x\uFF1Acc.director.getScene() \u4E3A\u6839\uFF0CgetBoundingBoxToWorld \u53D6\u4E16\u754C\u77E9\u5F62
  const cocosTree = () => {
    if (typeof cc === 'undefined' || !cc.director || typeof cc.director.getScene !== 'function') return null
    const scene = cc.director.getScene()
    if (!scene) return null
    const v3 = !!(cc.director.root || (cc.ENGINE_VERSION && String(cc.ENGINE_VERSION).charAt(0) === '3'))
    let vs = 0
    try { if (cc.view && cc.view.getVisibleSize) vs = cc.view.getVisibleSize().width || 0 } catch (e) {}
    const s = cssScaleOf(vs)
    const conv = (n, depth) => {
      if (!n || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      let rect = null
      try {
        if (v3 && n.getComponent) {
          const ut = n.getComponent('cc.UITransform')
          if (ut) {
            if (typeof ut.getBoundingBoxToWorld === 'function') {
              const b = ut.getBoundingBoxToWorld()
              rect = [b.x * s, b.y * s, b.width * s, b.height * s]
            } else if (n.getWorldPosition) {
              const wp = n.getWorldPosition()
              rect = [(wp.x - ut.contentSize.width / 2) * s, (wp.y - ut.contentSize.height / 2) * s, ut.contentSize.width * s, ut.contentSize.height * s]
            }
          }
        } else if (typeof n.getBoundingBoxToWorld === 'function') {
          const b = n.getBoundingBoxToWorld()
          rect = [b.x * s, b.y * s, b.width * s, b.height * s]
        }
      } catch (e) {}
      let comps = null
      try { if (n.getComponents) comps = n.getComponents('*').map((c) => (c && c.name) || (c && c.constructor && c.constructor.name) || '') } catch (e) {}
      const active = v3 ? (n.activeInHierarchy !== false) : (n.activeInHierarchy !== false)
      return {
        name: n.name || '',
        class: v3 ? 'cc.Node' : 'cc.Node',
        position: rect,
        eventList: null,
        responsible: active,
        visible: active,
        type: pickType(comps || [n.name]),
        maskRect: null,
        children: (n.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(scene, 0)
  }

  // Laya\uFF1ALaya.stage \u4E3A\u6839\uFF0CgetBounds + localToGlobal \u6362\u7B97\u4E16\u754C\u77E9\u5F62
  const layaTree = () => {
    if (typeof Laya === 'undefined' || !Laya.stage) return null
    const s = cssScaleOf(Number(Laya.stage.width) || 0)
    const rectOf = (o) => {
      try {
        if (typeof o.getBounds === 'function') {
          const b = o.getBounds()
          if (b && isFinite(b.width) && b.width > 0) {
            let gx = b.x, gy = b.y
            try {
              if (typeof o.localToGlobal === 'function') {
                const P = (Laya.Point) || (Laya.maths && Laya.maths.Point)
                const p = o.localToGlobal(P ? new P(b.x, b.y) : { x: b.x, y: b.y })
                if (p && isFinite(p.x)) { gx = p.x; gy = p.y }
              }
            } catch (e) {}
            return [gx * s, gy * s, b.width * s, b.height * s]
          }
        }
      } catch (e) {}
      const w = Number(o.width) || 0, h = Number(o.height) || 0
      return (w > 0 && h > 0) ? [(Number(o.x) || 0) * s, (Number(o.y) || 0) * s, w * s, h * s] : null
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      const visible = o.visible !== false
      const names = [o.name || '', o.constructor && o.constructor.name || '']
      return {
        name: o.name || '',
        class: (o.constructor && o.constructor.name) || 'laya.Node',
        position: rectOf(o),
        eventList: null,
        responsible: visible && o.mouseEnabled !== false,
        visible,
        type: pickType(names),
        maskRect: null,
        children: (o._childs || o.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(Laya.stage, 0)
  }

  // Egret\uFF1AMainContext.stage \u4E3A\u6839\uFF0ClocalToGlobal(0,0) \u53D6\u4E16\u754C\u5DE6\u4E0A\u89D2
  const egretTree = () => {
    if (typeof egret === 'undefined' || !egret.MainContext || !egret.MainContext.instance || !egret.MainContext.instance.stage) return null
    const stage = egret.MainContext.instance.stage
    const s = cssScaleOf(Number(stage.stageWidth) || 0)
    const rectOf = (o) => {
      try {
        let gx = Number(o.x) || 0, gy = Number(o.y) || 0
        if (typeof o.localToGlobal === 'function') {
          const p = o.localToGlobal(0, 0)
          if (p && isFinite(p.x)) { gx = p.x; gy = p.y }
        }
        const w = Number(o.width) || 0, h = Number(o.height) || 0
        return (w > 0 && h > 0) ? [(gx - (Number(o.anchorOffsetX) || 0)) * s, (gy - (Number(o.anchorOffsetY) || 0)) * s, w * s, h * s] : null
      } catch (e) { return null }
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      const visible = o.visible !== false
      const names = [o.name || '', o.constructor && o.constructor.name || '']
      const children = []
      try {
        const n = typeof o.numChildren === 'number' ? o.numChildren : 0
        for (let i = 0; i < n && budget > 0; i++) {
          const c = o.getChildAt ? o.getChildAt(i) : null
          if (c) children.push(conv(c, depth + 1))
        }
      } catch (e) {}
      return {
        name: o.name || '',
        class: (o.constructor && o.constructor.name) || 'egret.DisplayObject',
        position: rectOf(o),
        eventList: null,
        responsible: visible && o.touchEnabled !== false,
        visible,
        type: pickType(names),
        maskRect: null,
        children: children.filter(Boolean)
      }
    }
    return conv(stage, 0)
  }

  // PixiJS\uFF1A\u6839\u8282\u70B9\u4F9D\u6B21\u53D6 \u8C03\u7528\u65B9\u4F20\u5165\u7684\u8868\u8FBE\u5F0F\uFF08\u5E94\u7528\u6216\u821E\u53F0\uFF09\u2192 \u5168\u5C40\u4E0B\u5E26 stage \u7684\u5E94\u7528\u5B9E\u4F8B\uFF08\u5982 GameGlobal.app\uFF09\u3002
  // getBounds() \u7ED9\u51FA\u4E16\u754C\u5750\u6807\uFF08\u5C4F\u5E55\u5355\u4F4D\uFF09\uFF0C\u53EF\u89C1\u6027\u8981\u7EFC\u5408\u81EA\u8EAB\u4E0E\u7956\u5148\uFF0C\u53EF\u4EA4\u4E92\u770B eventMode / interactive
  const pixiTree = () => {
    const P = (typeof PIXI !== 'undefined' && PIXI) ? PIXI : (G && G.PIXI) || null
    if (!P || !P.Container) return null
    const isC = (o) => { try { return o instanceof P.Container } catch (e) { return false } }
    let root = null
    let app = null
    const custom = (() => { try { return (\${__PIXI_EXPR__}) } catch (e) { return null } })()
    if (custom && isC(custom.stage)) { root = custom.stage; app = custom }
    else if (isC(custom)) { root = custom }
    if (!root) {
      const bases = [G, typeof globalThis !== 'undefined' ? globalThis : null]
      for (const base of bases) {
        if (!base) continue
        let keys = []
        try { keys = Object.keys(base) } catch (e) {}
        for (const k of keys) {
          let v = null
          try { v = base[k] } catch (e) {}
          if (v && typeof v === 'object' && isC(v.stage) && (v.renderer || v.ticker)) { root = v.stage; app = v; break }
        }
        if (root) break
      }
    }
    if (!root) return null
    // \u821E\u53F0\u5750\u6807\u4E0E\u5C4F\u5E55\u4E00\u81F4\uFF0C\u8FD9\u91CC\u53EA\u5438\u6536\u753B\u5E03 CSS \u5C3A\u5BF8\u4E0E\u5E94\u7528\u903B\u8F91\u5BBD\u5EA6\u4E4B\u95F4\u7684\u7F29\u653E
    const s = cssScaleOf(app && app.screen ? Number(app.screen.width) || 0 : 0)
    const chainVisible = (o) => {
      for (let p = o; p; p = p.parent) { if (p.visible === false || p.renderable === false) return false }
      return true
    }
    const rectOf = (o) => {
      try {
        const b = o.getBounds()
        if (b && isFinite(b.width) && isFinite(b.height) && (b.width > 0 || b.height > 0)) return [b.x * s, b.y * s, b.width * s, b.height * s]
      } catch (e) {}
      return null
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      // \u538B\u7F29\u540E\u7684 Pixi \u7C7B\u540D\u4E0D\u53EF\u8BFB\uFF0C\u6309\u57FA\u7C7B\u5224\u65AD\u7C7B\u578B
      const isText = (P.Text && o instanceof P.Text) || (P.BitmapText && o instanceof P.BitmapText)
      const isGraphics = P.Graphics && o instanceof P.Graphics
      const isSprite = P.Sprite && o instanceof P.Sprite
      const kind = isText ? 'Text' : isGraphics ? 'Graphics' : isSprite ? 'Sprite' : 'Container'
      const interactive = o.eventMode === 'static' || o.eventMode === 'dynamic' || o.interactive === true
      const visible = chainVisible(o)
      return {
        name: o.name || o.label || '',
        class: kind,
        position: rectOf(o),
        eventList: null,
        responsible: visible && interactive,
        visible,
        type: kind === 'Text' ? 'label' : interactive ? 'button' : (pickType([kind]) || 'container'),
        maskRect: null,
        children: (o.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(root, 0)
  }

  let engine = null, tree = null
  if (typeof cc !== 'undefined' && cc && cc.director) { engine = 'cocos'; tree = cocosTree() }
  if (!tree && typeof Laya !== 'undefined' && Laya && Laya.stage) { engine = 'laya'; tree = layaTree() }
  if (!tree && typeof egret !== 'undefined' && egret && egret.MainContext) { engine = 'egret'; tree = egretTree() }
  if (!tree) { const t = pixiTree(); if (t) { engine = 'pixi'; tree = t } }
  if (!tree) return JSON.stringify({ ok: false, reason: '\u672A\u8BC6\u522B\u5230 Cocos / Laya / Egret / Pixi \u5F15\u64CE\uFF0C\u65E0\u6CD5\u751F\u6210\u8282\u70B9\u6811' + (typeof PIXI !== 'undefined' && PIXI ? '\uFF08\u5DF2\u68C0\u6D4B\u5230 PIXI\uFF0C\u4F46\u6CA1\u627E\u5230\u5E26 stage \u7684\u5E94\u7528\u5B9E\u4F8B\uFF0C\u53EF\u7528 pixiExpr \u6307\u5B9A\uFF0C\u5982 "GameGlobal.app" \u6216 "GameGlobal.app.stage"\uFF09' : '') })
  if (engine) {
    G.__autoTestNodeAdapter = { engine, at: Date.now(), nodes: ${MAX_NODES} - budget }
  }
  return JSON.stringify({ ok: true, engine, tree, nodes: ${MAX_NODES} - budget })
})()`;
    function adapterExpr(pixiExpr) {
      const text = pixiExpr ? "(" + String(pixiExpr) + ")" : "null";
      return ADAPTER_EXPR.replace("${__PIXI_EXPR__}", () => text);
    }
    var READ_TREE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const call = (fn) => {
    try {
      const r = fn.call(G.engineTest)
      return (typeof r === 'string') ? JSON.parse(r) : r
    } catch (e) { return null }
  }
  if (G.engineTest && typeof G.engineTest.getSceneTree === 'function') {
    const tree = call(G.engineTest.getSceneTree)
    if (tree) return JSON.stringify({ ok: true, source: 'engine', engine: (G.engineTest && G.engineTest.name) || 'engineTest', tree })
  }
  return JSON.stringify({ ok: false, reason: 'engineTest \u672A\u63D0\u4F9B getSceneTree' })
})()`;
    async function fetchTree(driver, { inject = true } = {}) {
      let raw = parseMaybeJSON(await driver.eval(READ_TREE_EXPR));
      if (raw && raw.ok && raw.tree) {
        return { available: true, source: "engine", engine: raw.engine || "engineTest", tree: raw.tree };
      }
      if (!inject) return { available: false, source: null, engine: detectEngineFrom(raw), tree: null };
      const injected = parseMaybeJSON(await driver.eval(adapterExpr(driver.pixiExpr)));
      if (injected && injected.ok && injected.tree) {
        return { available: true, source: "injected-" + injected.engine, engine: injected.engine, tree: injected.tree };
      }
      return {
        available: false,
        source: null,
        engine: null,
        tree: null,
        reason: injected && injected.reason || "\u5F15\u64CE\u672A\u63D0\u4F9B engineTest \u4E14\u65E0\u6CD5\u6CE8\u5165\u9002\u914D\u5668"
      };
    }
    function detectEngineFrom(raw) {
      return null;
    }
    function flatten(tree, { includeInvisible = true } = {}) {
      const out = [];
      const walk = (n, prefix, depth) => {
        if (!n) return;
        const path2 = prefix ? prefix + "/" + (n.name || "*") : n.name || "root";
        const rec = {
          path: path2,
          name: n.name || "",
          class: n.class || "",
          type: n.type || null,
          visible: !!n.visible,
          responsible: !!n.responsible,
          position: n.position || null,
          depth
        };
        const pos = rec.position;
        if (Array.isArray(pos) && pos.length >= 4 && isFinite(pos[0])) {
          rec.x = pos[0];
          rec.y = pos[1];
          rec.w = pos[2];
          rec.h = pos[3];
          rec.centerX = Math.round((pos[0] + pos[2] / 2) * 10) / 10;
          rec.centerY = Math.round((pos[1] + pos[3] / 2) * 10) / 10;
        }
        if (includeInvisible || rec.visible) out.push(rec);
        const children = n.children || [];
        for (let i = 0; i < children.length; i++) walk(children[i], path2, depth + 1);
      };
      walk(tree, "", 0);
      const seen = /* @__PURE__ */ new Map();
      for (const r of out) {
        const c = seen.get(r.path) || 0;
        seen.set(r.path, c + 1);
        if (c > 0) r.path = r.path + "#" + c;
      }
      return out;
    }
    function findNodes(flat, filter = {}) {
      const limit = filter.limit || 20;
      let nameRe = null;
      if (filter.name) {
        const s = String(filter.name);
        nameRe = s.startsWith("/") && s.length > 1 ? new RegExp(s.slice(1, s.lastIndexOf("/")), s.endsWith("/i") ? "i" : "") : null;
      }
      const matches = [];
      for (const n of flat) {
        if (filter.name != null) {
          const s = String(filter.name);
          const hit = nameRe ? nameRe.test(n.name || "") : (n.name || "").includes(s);
          if (!hit) continue;
        }
        if (filter.type != null && (n.type || "") !== String(filter.type)) continue;
        if (filter.class != null && !String(n.class).includes(String(filter.class))) continue;
        if (filter.visible === true && !n.visible) continue;
        if (filter.visible === false && n.visible) continue;
        if (filter.responsible === true && !n.responsible) continue;
        if (filter.responsible === false && n.responsible) continue;
        const m = { ...n };
        delete m.depth;
        delete m.position;
        matches.push(m);
        if (matches.length >= limit) break;
      }
      return { count: matches.length, truncated: matches.length >= limit, matches };
    }
    function hitTest(flat, x, y) {
      const contains = (n) => n.x !== void 0 && x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h;
      const covering = flat.filter(contains).sort((a, b) => b.depth - a.depth);
      const target = covering.find((n) => n.responsible);
      return {
        point: { x, y },
        hit: !!target,
        node: target ? compactNode(target) : null,
        // 覆盖该点但不可触达的节点（被更上层拦截或自身无响应）
        blocking: covering.filter((n) => !n.responsible).slice(0, 3).map(compactNode)
      };
    }
    function compactNode(n) {
      return {
        path: n.path,
        name: n.name,
        type: n.type || null,
        class: n.class,
        visible: n.visible,
        responsible: n.responsible,
        rect: n.x !== void 0 ? [n.x, n.y, n.w, n.h] : null,
        center: n.centerX !== void 0 ? { x: n.centerX, y: n.centerY } : null
      };
    }
    function tapTarget(node) {
      if (node.centerX === void 0) throw new Error("\u8282\u70B9 " + node.path + " \u6CA1\u6709\u53EF\u7528\u5750\u6807\uFF08position \u7F3A\u5931\uFF09");
      return { x: node.centerX, y: node.centerY };
    }
    function pruneTree(tree, depth = 3) {
      if (!tree || depth < 0) return null;
      const conv = (n, d) => {
        if (!n) return null;
        const children = n.children || [];
        const out = {
          name: n.name || "",
          type: n.type || null,
          visible: !!n.visible,
          responsible: !!n.responsible
        };
        if (Array.isArray(n.position)) out.position = n.position;
        if (d >= depth) out.childCount = children.length;
        else if (children.length) out.children = children.map((c) => conv(c, d + 1)).filter(Boolean);
        return out;
      };
      return conv(tree, 0);
    }
    function saveTree(driver, meta, tree) {
      try {
        const dir = path.join(driver.artifactsDir, "nodes");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "tree-" + stamp() + ".json");
        fs.writeFileSync(file, JSON.stringify({ ...meta, tree }, null, 2));
        if (typeof driver.noteProjectWrite === "function") driver.noteProjectWrite(file);
        return file;
      } catch (e) {
        return null;
      }
    }
    function treeStats(flat) {
      return {
        nodeCount: flat.length,
        visibleCount: flat.filter((n) => n.visible).length,
        responsibleCount: flat.filter((n) => n.responsible).length,
        withPosition: flat.filter((n) => n.x !== void 0).length
      };
    }
    module2.exports = {
      fetchTree,
      flatten,
      findNodes,
      hitTest,
      compactNode,
      tapTarget,
      pruneTree,
      saveTree,
      treeStats,
      stamp
    };
  }
});

// lib/run.js
var require_run = __commonJS({
  "lib/run.js"(exports2, module2) {
    var fs = require("fs");
    var nodes = require_nodes();
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    function sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    }
    function lookup(vars, ref) {
      if (typeof ref !== "string") return ref;
      const parts = ref.split(".");
      let cur = vars[parts[0]];
      for (let i = 1; i < parts.length; i++) {
        if (cur == null) return void 0;
        cur = cur[parts[i]];
      }
      return cur;
    }
    function resolvePoint(vars, spec, base) {
      if (spec.use) {
        const v = lookup(vars, spec.use);
        if (!v || typeof v !== "object") throw new Error(`\u5F15\u7528 "${spec.use}" \u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u5BF9\u8C61\uFF0C\u8BF7\u786E\u8BA4\u524D\u9762\u7684\u6B65\u9AA4\u5DF2\u7528 as:"${spec.use}" \u4FDD\u5B58\u7ED3\u679C`);
        const x2 = typeof v.centerX === "number" ? v.centerX : v.x;
        const y2 = typeof v.centerY === "number" ? v.centerY : v.y;
        if (typeof x2 !== "number" || typeof y2 !== "number") throw new Error(`\u5F15\u7528 "${spec.use}" \u91CC\u6CA1\u6709\u53EF\u7528\u5750\u6807\uFF08x/y \u6216 centerX/centerY\uFF09`);
        return { x: x2 + (spec.dx || 0), y: y2 + (spec.dy || 0) };
      }
      const x = lookup(vars, spec[base + "X"] !== void 0 ? spec[base + "X"] : spec.x);
      const y = lookup(vars, spec[base + "Y"] !== void 0 ? spec[base + "Y"] : spec.y);
      if (typeof x !== "number" || typeof y !== "number") {
        throw new Error('\u5750\u6807\u7F3A\u5931\uFF1A\u9700\u8981 x/y \u6570\u5B57\u3001\u5B57\u7B26\u4E32\u5F15\u7528\uFF08\u5982 "btn.centerX"\uFF09\u6216 use:"\u53D8\u91CF\u540D"');
      }
      return { x, y };
    }
    function briefValue(v, max = 200) {
      let s;
      try {
        s = JSON.stringify(v);
      } catch (e) {
        s = String(v);
      }
      if (s === void 0) s = String(v);
      return s.length > max ? s.slice(0, max) + "\u2026" : s;
    }
    async function execStep(driver, step, vars, ctx) {
      const t0 = Date.now();
      switch (step.type) {
        case "screenshot": {
          const scale = step.scale === void 0 ? 1 : step.scale;
          const file = step.save || `shots/run-shot-${stamp()}-${ctx.index}.png`;
          const buf = await driver.screenshot({ clip: step.clip });
          const saved = driver.saveArtifact(file, buf);
          if (step.inline) {
            return { file: saved, inline: scale === 1 ? buf : await driver.screenshot({ clip: step.clip, scale }) };
          }
          return { file: saved };
        }
        case "findImage": {
          let tpl;
          if (step.template) tpl = fs.readFileSync(ctx.resolve(step.template));
          else if (step.clip) {
            tpl = await driver.captureTemplate(step.clip, step.saveTemplate);
          } else {
            throw new Error("findImage \u9700\u8981 template \u6216 clip");
          }
          const found = await driver.findImage(tpl, { threshold: step.threshold, scales: step.scales });
          if (!found.matched) {
            const err = new Error(`\u6A21\u677F\u672A\u5339\u914D\uFF08\u5F97\u5206 ${found.score}\uFF0C\u9608\u503C ${step.threshold === void 0 ? 0.9 : step.threshold}\uFF09`);
            err.detail = found;
            throw err;
          }
          return found;
        }
        case "tap": {
          const p = resolvePoint(vars, step);
          await driver.tapGame(p.x, p.y, { holdMs: step.holdMs });
          return { x: Math.round(p.x), y: Math.round(p.y) };
        }
        case "longPress": {
          const p = resolvePoint(vars, step);
          await driver.longPressGame(p.x, p.y, { holdMs: step.holdMs || 800 });
          return { x: Math.round(p.x), y: Math.round(p.y), holdMs: step.holdMs || 800 };
        }
        case "drag": {
          const from = step.fromUse ? resolvePoint(vars, { use: step.fromUse }) : resolvePoint(vars, step, "from");
          const to = step.toUse ? resolvePoint(vars, { use: step.toUse }) : resolvePoint(vars, step, "to");
          await driver.dragGame(from, to, { steps: step.steps, stepMs: step.stepMs });
          return { fromX: Math.round(from.x), fromY: Math.round(from.y), toX: Math.round(to.x), toY: Math.round(to.y) };
        }
        case "waitFor": {
          await driver.waitForExpr(step.expr, { timeout: step.timeoutMs ?? 5e3, interval: step.intervalMs ?? 100 });
          return { waitedMs: Date.now() - t0 };
        }
        case "assert": {
          const ok = await driver.eval(step.expr);
          if (ok !== true) {
            const state = await driver.state().catch(() => null);
            const err = new Error(`\u72B6\u6001\u65AD\u8A00\u5931\u8D25: ${step.message || step.expr}\uFF08\u8868\u8FBE\u5F0F\u8FD4\u56DE ${briefValue(ok, 60)}\uFF09`);
            err.state = state;
            throw err;
          }
          return { ok: true };
        }
        case "state":
          return { value: await driver.state(step.expr) };
        case "eval":
          return { value: await driver.eval(step.expr) };
        // 节点树步骤：nodeFind 保存的变量带 centerX/centerY，可直接被 tap {use:"变量名"} 引用
        case "nodeFind": {
          if (!step.name && !step.path && !step.nodeType) throw new Error("nodeFind \u9700\u8981 name / path / nodeType \u4E4B\u4E00");
          const meta = await nodes.fetchTree(driver);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || ""));
          const flat = nodes.flatten(meta.tree);
          let picked = [];
          if (step.path) {
            const exact = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, "") === step.path.replace(/#\d+$/, ""));
            picked = exact;
          } else {
            picked = nodes.findNodes(flat, { name: step.name, type: step.nodeType, class: step.class, visible: step.visible, responsible: step.responsible, limit: 50 }).matches;
          }
          if (!picked.length) throw new Error("\u8282\u70B9\u672A\u627E\u5230: " + (step.path || step.name || step.nodeType));
          const first = picked[0];
          return {
            count: picked.length,
            source: meta.source,
            centerX: first.centerX,
            centerY: first.centerY,
            x: first.x,
            y: first.y,
            matches: picked
          };
        }
        case "nodeTap": {
          if (!step.name && !step.path) throw new Error("nodeTap \u9700\u8981 name \u6216 path");
          const meta = await nodes.fetchTree(driver);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || ""));
          const flat = nodes.flatten(meta.tree);
          let picked = [];
          if (step.path) {
            picked = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, "") === step.path.replace(/#\d+$/, ""));
          } else {
            picked = nodes.findNodes(flat, { name: step.name, limit: 50 }).matches;
          }
          if (!picked.length) throw new Error("\u8282\u70B9\u672A\u627E\u5230: " + (step.path || step.name));
          if (picked.length > 1 && step.index == null) throw new Error("\u5339\u914D\u5230 " + picked.length + " \u4E2A\u8282\u70B9\uFF0C\u4F20 index \u6307\u5B9A\uFF1A" + picked.slice(0, 3).map((m) => m.path).join(" | "));
          const node = picked[step.index || 0];
          if (node.responsible === false && step.force !== true) {
            throw new Error("\u8282\u70B9 " + node.path + " \u4E8B\u4EF6\u4E0D\u53EF\u89E6\u8FBE\uFF08\u88AB\u906E\u6321/\u4E0D\u53EF\u89C1\uFF09\uFF0C\u9884\u6D4B\u70B9\u51FB\u4E0D\u751F\u6548\uFF1Bforce:true \u53EF\u5F3A\u5236");
          }
          const target = nodes.tapTarget(node);
          await driver.tapGame(target.x, target.y, { holdMs: step.holdMs });
          return { x: target.x, y: target.y, node: nodes.compactNode(node) };
        }
        case "assertNode": {
          if (!step.name && !step.path && !step.nodeType) throw new Error("assertNode \u9700\u8981 name / path / nodeType \u4E4B\u4E00");
          const meta = await nodes.fetchTree(driver);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || ""));
          const flat = nodes.flatten(meta.tree);
          let matches;
          if (step.path) {
            matches = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, "") === step.path.replace(/#\d+$/, ""));
          } else {
            matches = nodes.findNodes(flat, { name: step.name, type: step.nodeType, class: step.class, limit: 50 }).matches;
          }
          const minCount = step.minCount == null ? 1 : step.minCount;
          if (matches.length < minCount) {
            const err = new Error("\u8282\u70B9\u65AD\u8A00\u5931\u8D25: " + (step.message || step.path || step.name || step.nodeType) + "\uFF08\u671F\u671B\u81F3\u5C11 " + minCount + " \u4E2A\uFF0C\u5B9E\u9645 " + matches.length + "\uFF09");
            err.state = null;
            throw err;
          }
          const first = matches[0];
          if (step.visible === true && !first.visible) throw new Error("\u8282\u70B9\u65AD\u8A00\u5931\u8D25: " + (step.message || first.path) + "\uFF08\u8282\u70B9\u4E0D\u53EF\u89C1\uFF09");
          if (step.responsible === true && !first.responsible) throw new Error("\u8282\u70B9\u65AD\u8A00\u5931\u8D25: " + (step.message || first.path) + "\uFF08\u8282\u70B9\u4E0D\u53EF\u89E6\u8FBE\uFF0C\u53EF\u80FD\u88AB\u906E\u6321\uFF09");
          return { count: matches.length, node: nodes.compactNode(first) };
        }
        case "sleep":
          await sleep(step.ms || 500);
          return { ms: step.ms || 500 };
        default:
          throw new Error("\u672A\u77E5\u6B65\u9AA4\u7C7B\u578B: " + step.type);
      }
    }
    function compactResult(step, value) {
      if (value && value.inline) {
        const { inline, ...rest } = value;
        return { ...rest, _inline: inline };
      }
      if (step.type === "state" || step.type === "eval") {
        return { value: briefValue(value.value, step.maxLength || 200) };
      }
      if (step.type === "findImage") {
        const { grid, ...rest } = value;
        return rest;
      }
      if (step.type === "nodeFind") {
        const { matches, ...rest } = value;
        return { ...rest, first: matches && matches[0] ? nodes.compactNode(matches[0]) : null };
      }
      return value;
    }
    async function runSteps(driver, steps, opts = {}) {
      const list = Array.isArray(steps) ? steps : [];
      if (!list.length) throw new Error("steps \u4E0D\u80FD\u4E3A\u7A7A");
      const vars = {};
      const results = [];
      const t0 = Date.now();
      let failed = null;
      let skip = 0;
      const log = opts.onLog || (() => {
      });
      for (let i = 0; i < list.length; i++) {
        const step = list[i] || {};
        if (skip > 0) {
          skip -= 1;
          results.push({ i, type: step.type, skipped: true });
          continue;
        }
        if (step.type && step.type !== "sleep" && step.beforeMs) await sleep(step.beforeMs);
        try {
          const value = await execStep(driver, step, vars, { index: i, resolve: opts.resolve || ((p) => p) });
          if (step.as) vars[step.as] = value;
          const r = { i, type: step.type, ok: true, ...step.as ? { as: step.as } : {}, ...compactResult(step, value) };
          results.push(r);
          log(`[run] #${i} ${step.type} ok`);
        } catch (e) {
          if (step.message && !String(e.message).includes(step.message)) e.message = `${step.message}\uFF1A${e.message}`;
          const onFail = step.onFail || "stop";
          results.push({ i, type: step.type, ok: false, error: e.message, ...e.detail ? { detail: e.detail } : {} });
          log(`[run] #${i} ${step.type} \u5931\u8D25: ${e.message}`);
          if (onFail === "continue") {
          } else if (onFail === "skip") {
            skip = step.skip || 1;
          } else {
            failed = {
              index: i,
              type: step.type,
              error: e.message,
              state: e.state || null,
              suggestion: step.type === "findImage" ? "\u786E\u8BA4\u6A21\u677F\u662F\u5426\u6765\u81EA\u5F53\u524D\u5206\u8FA8\u7387\uFF1B\u53EF\u964D\u4F4E threshold\u3001\u4F20 scales \u591A\u5C3A\u5EA6\uFF0C\u6216\u5148\u5185\u8054\u622A\u56FE\u67E5\u770B\u5F53\u524D\u753B\u9762" : step.type === "waitFor" || step.type === "assert" ? "\u786E\u8BA4\u6E38\u620F\u5DF2\u8FDB\u5165\u53EF\u4EA4\u4E92\u72B6\u6001\uFF1B\u53EF\u589E\u5927 timeoutMs\uFF0C\u6216\u7528 wxgame_state \u8BFB\u53D6\u5B9E\u9645\u72B6\u6001\u6838\u5BF9\u8868\u8FBE\u5F0F" : "\u67E5\u770B\u5931\u8D25\u622A\u56FE\uFF1B\u5F15\u7528\u5750\u6807\u65F6\u786E\u8BA4\u524D\u9762\u7684\u627E\u56FE\u6B65\u9AA4\u5DF2\u5339\u914D\u5E76\u7528 as \u4FDD\u5B58"
            };
            break;
          }
        }
        if (step.settleMs) await sleep(step.settleMs);
      }
      let failShot = null;
      let failInline = null;
      if (failed && opts.captureOnFail !== false) {
        try {
          failShot = driver.saveArtifact(`shots/run-fail-${stamp()}.png`, await driver.screenshot());
          const s = opts.inlineScale === void 0 ? 0.5 : opts.inlineScale;
          if (s !== 0) failInline = s === 1 ? fs.readFileSync(failShot) : await driver.screenshot({ scale: s });
        } catch (e) {
        }
      }
      for (const r of results) {
        if (r._inline) {
          r.inlineFile = driver.saveArtifact(`shots/run-shot-${stamp()}-${r.i}.png`, r._inline);
          delete r._inline;
        }
      }
      return {
        ok: !failed,
        steps: list.length,
        executed: results.filter((r) => !r.skipped).length,
        durationMs: Date.now() - t0,
        failed,
        failShot,
        failInline,
        vars: Object.keys(vars),
        results
      };
    }
    module2.exports = { runSteps, lookup, resolvePoint };
  }
});

// lib/behavior.js
var require_behavior = __commonJS({
  "lib/behavior.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var SKIP_DIR = /^(node_modules|dist|build|\.git|\.wx-autotest|coverage|library|temp)$/;
    var TEST_FILE = /(^|\/__tests__\/[^/]+|\.(test|spec))\.[cm]?[jt]sx?$/;
    var MAX_FILES = 200;
    var MAX_CASES = 300;
    var BLOCK_RE = /```json\s*\n([\s\S]*?)\n```/;
    function parseCases(file, text) {
      const cases = [];
      const stack = [];
      const lines = text.split("\n");
      const re = /^(\s*)(x?)(describe|it|test)((?:\.\w+)*)\s*\(\s*(['"`])([^'"`]*)\5/;
      for (let i = 0; i < lines.length && cases.length < MAX_CASES; i++) {
        const m = re.exec(lines[i]);
        if (!m) continue;
        const mods = m[4] || "";
        if (m[3] === "describe") {
          if (m[2]) continue;
          while (stack.length && stack[stack.length - 1].indent >= m[1].length) stack.pop();
          stack.push({ indent: m[1].length, title: m[6] });
          continue;
        }
        const fullTitle = [...stack.map((s) => s.title), m[6]].join(" \u203A ");
        cases.push({ file, line: i + 1, title: m[6], fullTitle, skipped: !!m[2] || /\.skip\b/.test(mods), todo: /\.todo\b/.test(mods), each: /\.each\b/.test(mods) });
      }
      return cases;
    }
    function scanUnitTests(root) {
      const files = [];
      const walk = (dir, depth) => {
        if (depth > 12 || files.length >= MAX_FILES) return;
        let names;
        try {
          names = fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          return;
        }
        for (const n of names) {
          const p = path.join(dir, n.name);
          if (n.isDirectory()) {
            if (!SKIP_DIR.test(n.name) && !n.name.startsWith(".")) walk(p, depth + 1);
            continue;
          }
          const rel = path.relative(root, p).split(path.sep).join("/");
          if (!TEST_FILE.test(rel) || /(config|setup|teardown)/i.test(n.name)) continue;
          let cases = [];
          try {
            cases = parseCases(p, fs.readFileSync(p, "utf8"));
          } catch (e) {
          }
          files.push({ file: p, rel, cases });
        }
      };
      if (root && fs.existsSync(root)) walk(root, 0);
      files.sort((a, b) => a.rel.localeCompare(b.rel));
      return { files, cases: files.flatMap((f) => f.cases.map((c) => ({ ...c, rel: f.rel }))) };
    }
    var cell = (v, n = 120) => String(v == null ? "" : v).replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, n);
    function buildPlanMd({ project, tests, runtime, planFile }) {
      const active = tests.cases.filter((c) => !c.skipped);
      const cases = buildCases({ tests, runtime });
      const ready = cases.filter((c) => !isDraft(c)).length;
      const lines = [
        `# \u884C\u4E3A\u6D4B\u8BD5\u5B9E\u65BD\u65B9\u6848 \xB7 ${path.basename(project)}`,
        "",
        "> \u672C\u6587\u6863\u7531 wxgame_plan_behavior \u751F\u6210\uFF0C**\u9700\u8981\u5BA1\u6838\u540E\u624D\u4F1A\u6267\u884C**\u3002\u53EF\u4EE5\u76F4\u63A5\u4FEE\u6539\u672C\u6587\u6863\u672B\u5C3E\u7684 JSON\uFF08\u8865\u5145\u64CD\u4F5C\u6B65\u9AA4\u4E0E\u65AD\u8A00\u3001\u589E\u5220\u7528\u4F8B\uFF09\u3002",
        `> \u5BA1\u6838\u901A\u8FC7\u540E\u8C03\u7528 \`wxgame_run_behavior {file: "${planFile}", approved: true}\`\u3002\u672A\u83B7\u786E\u8BA4\u4E0D\u4F1A\u6267\u884C\u3002`,
        "",
        "## 1. \u8303\u56F4",
        "",
        `- \u5DE5\u7A0B\uFF1A${project}`,
        `- \u753B\u5E03\uFF1A${runtime.gameW} \xD7 ${runtime.gameH}\uFF08\u6E38\u620F\u5750\u6807\uFF0C\u4E0E\u622A\u56FE\u3001\u8282\u70B9\u5750\u6807\u4E00\u81F4\uFF09`,
        `- \u72B6\u6001\u8BFB\u53D6\uFF1A${runtime.stateExpr ? `\u5EFA\u8BAE\u7528 \`wxgame_state {expr: "${runtime.stateExpr}"}\` \u8BFB\u53D6\u6E38\u620F\u72B6\u6001\uFF0C\u65AD\u8A00\u5199\u6210 \`{type: "assert", expr: "..."}\`` : "\u672A\u5728 GameGlobal \u4E0A\u627E\u5230\u5E38\u89C1\u7684\u72B6\u6001\u5BF9\u8C61\uFF08databus / store / state\uFF09\uFF0C\u9700\u8981\u5BA1\u6838\u65F6\u6307\u5B9A\u8BFB\u53D6\u54EA\u4E2A\u5168\u5C40\u53D8\u91CF"}`,
        tests.files.length ? `- \u5355\u5143\u6D4B\u8BD5\uFF1A${tests.files.length} \u4E2A\u6587\u4EF6\uFF0C${tests.cases.length} \u6761\u7528\u4F8B\uFF08\u8DF3\u8FC7\u6216\u5F85\u529E\u7684 ${tests.cases.length - active.length} \u6761\uFF09` : "- \u5355\u5143\u6D4B\u8BD5\uFF1A**\u672A\u53D1\u73B0\u5355\u5143\u6D4B\u8BD5**\uFF08\u67E5\u627E\u89C4\u5219\uFF1A`*.test.*`\u3001`*.spec.*`\u3001`__tests__/` \u76EE\u5F55\uFF09\u3002\u672C\u65B9\u6848\u7684\u7528\u4F8B\u53EA\u5305\u542B\u8FD0\u884C\u57FA\u7EBF\u68C0\u67E5\uFF0C\u9700\u8981\u8865\u5145\u4E1A\u52A1\u7528\u4F8B\u3002",
        "",
        "## 2. \u5355\u5143\u6D4B\u8BD5\u6E05\u5355",
        ""
      ];
      if (!tests.cases.length) lines.push("\u65E0\u3002", "");
      else {
        lines.push("| \u6587\u4EF6 | \u884C | \u7528\u4F8B | \u72B6\u6001 |", "|---|---|---|---|");
        for (const c of tests.cases) lines.push(`| ${cell(c.rel, 80)} | ${c.line} | ${cell(c.fullTitle)} | ${c.skipped ? "\u8DF3\u8FC7" : c.todo ? "\u5F85\u529E" : c.each ? "\u53C2\u6570\u5316" : "\u6709\u6548"} |`);
        lines.push("");
      }
      lines.push(
        "## 3. \u884C\u4E3A\u7528\u4F8B",
        "",
        "\u72B6\u6001\u4E3A\u300C\u5F85\u8865\u5145\u300D\u7684\u7528\u4F8B\u7531\u5355\u5143\u6D4B\u8BD5\u8F6C\u6362\u800C\u6765\uFF0C\u64CD\u4F5C\u6B65\u9AA4\u548C\u9884\u671F\u7ED3\u679C\u9700\u8981\u5BA1\u6838\u65F6\u8865\u9F50\uFF08\u5728 JSON \u91CC\u586B `steps`\uFF09\u3002\u6BCF\u4E00\u6B65\u5931\u8D25\u5373\u505C\u6B62\u8BE5\u7528\u4F8B\u3002",
        "",
        "| # | \u7528\u4F8B | \u6765\u6E90 | \u72B6\u6001 |",
        "|---|---|---|---|"
      );
      cases.forEach((c, i) => lines.push(`| ${i + 1} | ${cell(c.title)} | ${c.source ? `${cell(c.source.file, 60)}:${c.source.line}` : "-"} | ${isDraft(c) ? "\u5F85\u8865\u5145" : "\u53EF\u76F4\u63A5\u6267\u884C"} |`));
      lines.push(
        "",
        "## 4. \u5199\u6B65\u9AA4\u65F6\u53EF\u7528\u7684\u505A\u6CD5",
        "",
        '- \u70B9\u51FB\uFF1A`{type: "tap", x, y}`\uFF0C\u5750\u6807\u4E3A\u6E38\u620F\u5750\u6807\uFF1B\u7528 `wxgame_node_tree` / `wxgame_node_find` \u53D6\u8282\u70B9\u4E2D\u5FC3\u5750\u6807\uFF0C\u6216\u7528 `findImage` \u627E\u56FE\u540E `tap {use: "\u53D8\u91CF\u540D"}`\u3002',
        '- \u7B49\u5F85\uFF1A`{type: "waitFor", expr, timeoutMs}`\uFF1B\u65AD\u8A00\uFF1A`{type: "assert", expr, message}`\uFF0C`expr` \u5728\u6E38\u620F\u4E0A\u4E0B\u6587\u91CC\u6C42\u503C\uFF0C\u5FC5\u987B\u8FD4\u56DE true\u3002',
        "- \u6BCF\u4E2A\u7528\u4F8B\u7684\u6B65\u9AA4\u4ECE\u5F53\u524D\u753B\u9762\u5F00\u59CB\u6267\u884C\uFF1B\u7528\u4F8B\u4E4B\u95F4\u9700\u8981\u91CD\u7F6E\u6E38\u620F\u65F6\uFF0C\u628A\u91CD\u7F6E\u64CD\u4F5C\u5199\u8FDB\u8BE5\u7528\u4F8B `steps` \u7684\u5F00\u5934\u3002",
        "",
        "## 5. \u5BA1\u6838\u8981\u70B9",
        "",
        "- \u5355\u5143\u6D4B\u8BD5\u8F6C\u6362\u6765\u7684\u7528\u4F8B\u8981\u843D\u5230\u753B\u9762\u4E0A\uFF1A\u64CD\u4F5C\u5BF9\u5E94\u4EC0\u4E48\u70B9\u51FB\u3001\u9884\u671F\u5BF9\u5E94\u54EA\u6761\u72B6\u6001\u65AD\u8A00\u3002\u7EAF\u51FD\u6570\u7C7B\u7684\u5355\u5143\u6D4B\u8BD5\u6CA1\u6709\u5BF9\u5E94\u7684\u754C\u9762\u884C\u4E3A\u65F6\uFF0C\u76F4\u63A5\u5220\u9664\u8BE5\u7528\u4F8B\u3002",
        "- \u65AD\u8A00\u8868\u8FBE\u5F0F\u8981\u5199\u6210\u80FD\u4ECE\u6E38\u620F\u5168\u5C40\u5BF9\u8C61\u8BFB\u5230\u7684\u5185\u5BB9\uFF0C\u4F8B\u5982 `GameGlobal.databus.score === 1`\u3002",
        "- \u4FEE\u6539\u540E\u628A\u6587\u6863\u672B\u5C3E JSON \u91CC\u7684\u7528\u4F8B\u89C6\u4E3A\u6700\u7EC8\u7248\u672C\uFF1B`steps` \u4E3A\u7A7A\u7684\u7528\u4F8B\u6267\u884C\u65F6\u4F1A\u88AB\u8DF3\u8FC7\u3002",
        "",
        "## 6. \u53EF\u6267\u884C\u7528\u4F8B\uFF08JSON\uFF09",
        "",
        "```json",
        JSON.stringify({ name: `\u884C\u4E3A\u6D4B\u8BD5 \xB7 ${path.basename(project)}`, cases }, null, 2),
        "```",
        ""
      );
      return { md: lines.join("\n"), cases };
    }
    function buildCases({ tests, runtime }) {
      const base = [{ title: "\u3010\u57FA\u7EBF\u3011\u8FD0\u884C 2 \u79D2\u540E\u6E38\u620F\u5168\u5C40\u5BF9\u8C61\u4ECD\u53EF\u8BFB", steps: [{ type: "sleep", ms: 2e3 }, { type: "assert", expr: 'typeof GameGlobal !== "undefined"', message: "\u6E38\u620F\u5168\u5C40\u5BF9\u8C61\u5B58\u5728" }] }];
      if (runtime.hasDatabus) {
        base.push({
          title: "\u3010\u57FA\u7EBF\u3011\u72B6\u6001\u91CC\u7684\u6570\u503C\u90FD\u662F\u6709\u9650\u503C",
          steps: [{ type: "assert", expr: 'Object.keys(GameGlobal.databus).every(function (k) { var v = GameGlobal.databus[k]; return typeof v !== "number" || isFinite(v) })', message: "\u72B6\u6001\u6570\u503C\u5FC5\u987B\u6709\u9650" }]
        });
      }
      const converted = tests.cases.filter((c) => !c.skipped && !c.todo).map((c) => ({ title: `\u3010\u5355\u5143\u6D4B\u8BD5\u8F6C\u6362\u3011${c.fullTitle}`, steps: [], source: { file: c.rel, line: c.line } }));
      return [...base, ...converted];
    }
    var isDraft = (c) => !(c.steps && c.steps.length);
    function parsePlan(file) {
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch (e) {
        throw new Error(`\u8BFB\u4E0D\u5230\u65B9\u6848\u6587\u6863 ${file}\uFF1A${e.message}`);
      }
      const m = BLOCK_RE.exec(text);
      if (!m) throw new Error(`\u65B9\u6848\u6587\u6863 ${file} \u91CC\u6CA1\u6709 \`\`\`json \u4EE3\u7801\u5757\uFF0C\u65E0\u6CD5\u53D6\u5F97\u53EF\u6267\u884C\u7528\u4F8B\u3002\u8BF7\u7528 wxgame_plan_behavior \u91CD\u65B0\u751F\u6210`);
      let plan;
      try {
        plan = JSON.parse(m[1]);
      } catch (e) {
        throw new Error(`\u65B9\u6848\u6587\u6863 ${file} \u91CC\u7684\u7528\u4F8B JSON \u4E0D\u662F\u5408\u6CD5 JSON\uFF1A${e.message}`);
      }
      if (!plan || !Array.isArray(plan.cases)) throw new Error(`\u65B9\u6848\u6587\u6863 ${file} \u7684\u7528\u4F8B JSON \u5E94\u4E3A {name, cases: [...]}`);
      return plan;
    }
    module2.exports = { scanUnitTests, buildPlanMd, buildCases, isDraft, parsePlan };
  }
});

// lib/design.js
var require_design = __commonJS({
  "lib/design.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var os = require("os");
    var http = require("http");
    var https = require("https");
    var { PNG } = require_png();
    var { resizePng } = require_matcher();
    var { diffPng } = require_diff();
    var NO_DESIGN = "\u7F3A\u5C11 design\uFF1A\u8BBE\u8BA1\u56FE\u8FD8\u539F\u5EA6\u6D4B\u8BD5\u5FC5\u987B\u5148\u5411\u7528\u6237\u63D0\u4F9B\u8BBE\u8BA1\u7A3F\u6765\u6E90\uFF08.pen \u6587\u4EF6\u3001\u8BBE\u8BA1\u56FE PNG \u6216\u53EF\u76F4\u63A5\u4E0B\u8F7D\u7684\u56FE\u7247\u5730\u5740\uFF09\uFF0C\u62FF\u5230\u540E\u518D\u8C03\u7528\u672C\u5DE5\u5177";
    function download(url, depth = 0) {
      return new Promise((res, rej) => {
        const mod = /^https:/i.test(url) ? https : http;
        const req = mod.get(url, (r) => {
          if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && depth < 3) {
            r.resume();
            res(download(new URL(r.headers.location, url).href, depth + 1));
            return;
          }
          if (r.statusCode !== 200) {
            r.resume();
            rej(new Error(`\u4E0B\u8F7D\u8BBE\u8BA1\u56FE\u5931\u8D25\uFF1AHTTP ${r.statusCode}`));
            return;
          }
          const chunks = [];
          let size = 0;
          r.on("data", (d) => {
            size += d.length;
            if (size > 20 * 1024 * 1024) req.destroy(new Error("\u8BBE\u8BA1\u56FE\u8D85\u8FC7 20MB"));
            else chunks.push(d);
          });
          r.on("end", () => res(Buffer.concat(chunks)));
          r.on("error", rej);
        });
        req.on("error", (e) => rej(new Error(`\u4E0B\u8F7D\u8BBE\u8BA1\u56FE\u5931\u8D25\uFF1A${e.message}`)));
        req.setTimeout(15e3, () => req.destroy(new Error("\u4E0B\u8F7D\u8BBE\u8BA1\u56FE\u8D85\u65F6")));
      });
    }
    function parsePen(text, frame) {
      let root;
      try {
        root = JSON.parse(text);
      } catch (e) {
        throw new Error(`\u8BBE\u8BA1\u6587\u4EF6\u4E0D\u662F\u5408\u6CD5\u7684 JSON\uFF08.pen \u6587\u4EF6\u5E94\u4E3A JSON\uFF09\uFF1A${e.message}`);
      }
      const tops = root.children || [];
      if (!tops.length) throw new Error("\u8BBE\u8BA1\u6587\u4EF6\u91CC\u6CA1\u6709\u56FE\u5C42\uFF08children \u4E3A\u7A7A\uFF09");
      const find = (list) => {
        for (const n of list) {
          if (frame && (n.id === frame || n.name === frame)) return n;
          const hit = find(n.children || []);
          if (hit) return hit;
        }
        return null;
      };
      const node = frame && find(tops) || tops.find((n) => typeof n.width === "number" && typeof n.height === "number" && (n.children || []).length) || tops[0];
      if (typeof node.width !== "number" || typeof node.height !== "number") throw new Error(`\u8BBE\u8BA1\u7A3F\u6839\u56FE\u5C42\u300C${node.name || node.id}\u300D\u6CA1\u6709\u56FA\u5B9A\u7684\u5BBD\u9AD8\uFF0C\u65E0\u6CD5\u786E\u5B9A\u753B\u5E03\u5C3A\u5BF8`);
      return { frame: { id: node.id, name: node.name || "", width: node.width, height: node.height }, layers: flatten(node, 0, 0).slice(1) };
    }
    function flatten(n, ax, ay) {
      const x = ax + (typeof n.x === "number" ? n.x : 0);
      const y = ay + (typeof n.y === "number" ? n.y : 0);
      const out = [{
        id: n.id,
        name: n.name || "",
        type: n.type || null,
        x,
        y,
        w: typeof n.width === "number" ? n.width : null,
        h: typeof n.height === "number" ? n.height : null,
        text: typeof n.content === "string" ? n.content : null,
        fill: typeof n.fill === "string" ? n.fill : null,
        fontSize: typeof n.fontSize === "number" ? n.fontSize : null,
        hasChildren: !!(n.children && n.children.length)
      }];
      for (const c of n.children || []) out.push(...flatten(c, x, y));
      return out;
    }
    async function loadDesign(design) {
      const s = String(design || "").trim();
      if (/^https?:\/\//i.test(s)) {
        const buf = await download(s);
        if (buf.toString("utf8", 0, 1) === "{") return { kind: "pen", source: s, ...parsePen(buf.toString("utf8"), null) };
        return { kind: "image", source: s, image: buf };
      }
      if (!path.isAbsolute(s)) throw new Error("design \u8BF7\u4F20\u8BBE\u8BA1\u7A3F\u7684\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u6216\u53EF\u76F4\u63A5\u4E0B\u8F7D\u7684\u56FE\u7247\u5730\u5740");
      if (!fs.existsSync(s)) throw new Error(`\u627E\u4E0D\u5230\u8BBE\u8BA1\u6587\u4EF6 ${s}`);
      if (/\.pen$/i.test(s)) return { kind: "pen", source: s, ...parsePen(fs.readFileSync(s, "utf8"), null) };
      if (!/\.png$/i.test(s)) throw new Error("design \u53EA\u652F\u6301 .pen \u6587\u4EF6\u6216 PNG \u56FE\u7247\uFF08\u5176\u5B83\u683C\u5F0F\u6216\u5728\u7EBF\u8BBE\u8BA1\u8BF7\u5148\u5BFC\u51FA\u4E3A PNG\uFF09");
      return { kind: "image", source: s, image: fs.readFileSync(s) };
    }
    var round = (v) => Math.round(v * 10) / 10;
    var median = (arr) => {
      const s = [...arr].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length ? round((s[m - (s.length % 2 ? 0 : 1)] + s[m]) / 2) : 0;
    };
    function compareGeometry(layers, match, { scale = 1, tolerance = 2 } = {}) {
      const T = tolerance;
      const rows = [];
      const unmatched = [];
      for (const l of layers) {
        const rt = match(l);
        if (!rt || typeof rt.x !== "number") {
          unmatched.push(l.name || l.id);
          continue;
        }
        const dw = l.w != null && rt.w != null ? round(rt.w - l.w * scale) : null;
        const dh = l.h != null && rt.h != null ? round(rt.h - l.h * scale) : null;
        rows.push({ layer: l.name || l.id, type: l.type, design: { x: round(l.x), y: round(l.y), w: l.w, h: l.h }, runtime: { x: round(rt.x), y: round(rt.y), w: rt.w, h: rt.h }, dx: round(rt.x - l.x * scale), dy: round(rt.y - l.y * scale), dw, dh });
      }
      let globalOffset = null;
      if (rows.length >= 2) {
        const mx = median(rows.map((r) => r.dx)), my = median(rows.map((r) => r.dy));
        const same = rows.filter((r) => Math.abs(r.dx - mx) <= Math.max(T, 1) && Math.abs(r.dy - my) <= Math.max(T, 1)).length;
        if ((Math.abs(mx) > T || Math.abs(my) > T) && same >= rows.length * 0.8) globalOffset = { x: mx, y: my };
      }
      for (const r of rows) {
        const x = r.dx - (globalOffset ? globalOffset.x : 0), y = r.dy - (globalOffset ? globalOffset.y : 0);
        const sizeOk = (d, size) => d == null || Math.abs(d) <= Math.max(T, (size || 0) * scale * 0.05);
        r.ok = Math.abs(x) <= T && Math.abs(y) <= T && sizeOk(r.dw, r.design.w) && sizeOk(r.dh, r.design.h);
      }
      return { rows, unmatched, globalOffset };
    }
    function imageDiff(image, shotBuf) {
      const shot = PNG.sync.read(shotBuf);
      let img = PNG.sync.read(image);
      const scale = shot.width / img.width;
      if (scale !== 1) img = PNG.sync.read(resizePng(image, scale));
      const w = Math.min(shot.width, img.width), h = Math.min(shot.height, img.height);
      if (w < 2 || h < 2) return { error: "\u8BBE\u8BA1\u56FE\u4E0E\u622A\u56FE\u5C3A\u5BF8\u65E0\u6CD5\u5BF9\u9F50" };
      const a = new PNG({ width: w, height: h });
      for (let y = 0; y < h; y++) shot.data.copy(a.data, y * w * 4, y * shot.width * 4, y * shot.width * 4 + w * 4);
      const b = new PNG({ width: w, height: h });
      for (let y = 0; y < h; y++) img.data.copy(b.data, y * w * 4, y * img.width * 4, y * img.width * 4 + w * 4);
      const d = diffPng(PNG.sync.write(a), PNG.sync.write(b));
      return { diffRatio: d.diffRatio, changedPixels: d.changedPixels, compared: { width: w, height: h }, boundingBox: d.boundingBox, diffBuffer: d.diffBuffer };
    }
    var scaleOf = (frame, gameW) => frame && frame.width ? gameW / frame.width : 1;
    var comparable = (layers) => layers.filter((l) => (l.name || l.id) && (l.w != null || l.h != null || l.text != null));
    function matcher(flat) {
      const used = /* @__PURE__ */ new Set();
      return (l) => {
        const name = l.name;
        if (!name) return null;
        const cands = flat.filter((n) => n.x !== void 0 && !used.has(n.path) && (n.name === name || n.path.replace(/#\d+$/, "").endsWith("/" + name)));
        if (!cands.length) return null;
        used.add(cands[0].path);
        return { x: cands[0].x, y: cands[0].y, w: cands[0].w, h: cands[0].h, node: cands[0].path };
      };
    }
    function saveDiffBuffer(buf) {
      const file = path.join(os.tmpdir(), `wxgame-design-diff-${Date.now()}.png`);
      fs.writeFileSync(file, buf);
      return file;
    }
    module2.exports = { NO_DESIGN, loadDesign, compareGeometry, imageDiff, scaleOf, comparable, matcher, saveDiffBuffer };
  }
});

// lib/frame-stats.js
var require_frame_stats = __commonJS({
  "lib/frame-stats.js"(exports2, module2) {
    var INSTALL_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  if (!root) return JSON.stringify({ ok: false, reason: 'no global' })
  if (root.__autoTestFrames) return JSON.stringify({ ok: true, installed: true })
  const F = (root.__autoTestFrames = { dts: new Float32Array(4096), idx: 0, n: 0, last: 0, hitches: [], max: 4096 })
  const tick = (ts) => {
    try {
      const now = (typeof ts === 'number') ? ts : Date.now()
      if (F.last) {
        const dt = now - F.last
        // \u9875\u9762\u5207\u5230\u540E\u53F0\u4F1A\u4EA7\u751F\u8D85\u5927\u95F4\u9694\uFF0C\u4E0D\u8BA1\u5165\u7EDF\u8BA1
        if (dt > 0 && dt < 2000) {
          F.dts[F.idx] = dt
          F.idx = (F.idx + 1) % F.max
          if (F.n < F.max) F.n += 1
          if (dt >= 50) {
            F.hitches.push({ t: Date.now(), dt: Math.round(dt * 10) / 10 })
            if (F.hitches.length > 200) F.hitches.shift()
          }
        }
      }
      F.last = now
    } catch (e) {}
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return JSON.stringify({ ok: true, installed: true })
})()`;
    var STATS_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  const F = root && root.__autoTestFrames
  if (!F) return JSON.stringify({ installed: false })
  const n = F.n
  const dts = new Array(n)
  for (let i = 0; i < n; i++) dts[i] = F.dts[i]
  dts.sort((a, b) => a - b)
  const pct = (p) => (n ? Math.round(dts[Math.min(n - 1, Math.floor((n - 1) * p))] * 10) / 10 : null)
  let over33 = 0, over50 = 0, over100 = 0, sum = 0
  for (let i = 0; i < n; i++) {
    const v = dts[i]
    sum += v
    if (v > 33.4) over33++
    if (v > 50) over50++
    if (v > 100) over100++
  }
  const res = JSON.stringify({
    installed: true,
    frames: n,
    frameMsAvg: n ? Math.round((sum / n) * 10) / 10 : null,
    frameMsP50: pct(0.5), frameMsP95: pct(0.95), frameMsP99: pct(0.99),
    frameMsMax: n ? Math.round(dts[n - 1] * 10) / 10 : null,
    over33ms: over33, over50ms: over50, over100ms: over100,
    longFrameRatio: n ? Math.round((over33 / n) * 1000) / 1000 : 0,
    hitches: F.hitches.slice(-30)
  })
  // \u8BFB\u53D6\u5373\u6E05\u96F6\uFF0C\u4E0B\u4E00\u6B21\u91C7\u6837\u4ECE\u96F6\u5F00\u59CB
  F.idx = 0; F.n = 0; F.hitches = []
  return res
})()`;
    var HITCH_COUNT_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  const F = root && root.__autoTestFrames
  if (!F) return JSON.stringify({ installed: false })
  return JSON.stringify({ installed: true, hitches: F.hitches.length, last: F.hitches.length ? F.hitches[F.hitches.length - 1] : null })
})()`;
    var FrameStats = class {
      constructor(driver, opts = {}) {
        this.driver = driver;
        this.pollMs = opts.pollMs || 250;
        this.maxShots = opts.maxShots === void 0 ? 3 : opts.maxShots;
        this.jankShots = [];
        this.lastHitchCount = 0;
      }
      async start() {
        const raw = await this.driver.eval(INSTALL_EXPR);
        const info = raw ? JSON.parse(raw) : { ok: false };
        if (!info.ok) throw new Error("\u5E27\u63A2\u9488\u5B89\u88C5\u5931\u8D25: " + (info.reason || "\u672A\u77E5\u539F\u56E0"));
        return info;
      }
      // 采样 seconds 秒；期间轮询卡顿计数，出现新的卡顿时截图留证
      async sample(seconds) {
        const deadline = Date.now() + Math.max(1, seconds) * 1e3;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, this.pollMs));
          if (this.jankShots.length >= this.maxShots) continue;
          let m = null;
          try {
            m = JSON.parse(await this.driver.eval(HITCH_COUNT_EXPR));
          } catch (e) {
            continue;
          }
          if (!m || !m.installed || m.hitches <= this.lastHitchCount) continue;
          this.lastHitchCount = m.hitches;
          const name = `shots/jank-${Date.now()}.png`;
          try {
            const file = this.driver.saveArtifact(name, await this.driver.screenshot());
            this.jankShots.push({ file, hitch: m.last });
          } catch (e) {
          }
        }
        return this.read();
      }
      async read() {
        const raw = await this.driver.eval(STATS_EXPR);
        return JSON.parse(raw);
      }
      // 把帧统计整理成带判定与异常的结果
      summarize(stats, seconds, opts = {}) {
        const longFrameRatioMax = opts.longFrameRatioMax === void 0 ? 0.05 : opts.longFrameRatioMax;
        const p99Max = opts.p99MaxMs === void 0 ? 50 : opts.p99MaxMs;
        const anomalies = [];
        if (stats.frames < 10) {
          anomalies.push({ kind: "frame_stats_unavailable", brief: `\u4EC5\u91C7\u96C6\u5230 ${stats.frames} \u5E27\uFF0C\u65E0\u6CD5\u505A\u5E27\u7A33\u5B9A\u6027\u5224\u5B9A` });
        } else {
          if (stats.longFrameRatio > longFrameRatioMax) {
            anomalies.push({
              kind: "frame_jank",
              brief: `\u957F\u5E27\uFF08>33ms\uFF09\u5360\u6BD4 ${(stats.longFrameRatio * 100).toFixed(1)}%\uFF08\u9608\u503C ${(longFrameRatioMax * 100).toFixed(1)}%\uFF09\uFF0C\u5171 ${stats.over33ms} \u5E27`,
              longFrameRatio: stats.longFrameRatio,
              over33ms: stats.over33ms
            });
          }
          if (stats.frameMsP99 > p99Max) {
            anomalies.push({ kind: "frame_p99_high", brief: `P99 \u5E27\u65F6\u95F4 ${stats.frameMsP99}ms\uFF08\u9608\u503C ${p99Max}ms\uFF09`, frameMsP99: stats.frameMsP99 });
          }
        }
        return {
          at: (/* @__PURE__ */ new Date()).toISOString(),
          seconds,
          ...stats,
          // 每秒卡顿次数：>100ms 的帧按次数计
          stuttersPerSecond: stats.frames && seconds ? Math.round(stats.over100ms / seconds * 100) / 100 : null,
          jankShots: this.jankShots,
          thresholds: { longFrameRatioMax, p99MaxMs: p99Max },
          passed: anomalies.length === 0,
          anomalyCount: anomalies.length,
          anomalies: anomalies.map((a) => ({ ...a, at: (/* @__PURE__ */ new Date()).toISOString() }))
        };
      }
    };
    async function measureFrames(driver, { seconds = 5, ...opts } = {}) {
      const stats = new FrameStats(driver, opts);
      await stats.start();
      const raw = await stats.sample(seconds);
      return stats.summarize(raw, seconds, opts);
    }
    module2.exports = { FrameStats, measureFrames };
  }
});

// lib/record.js
var require_record = __commonJS({
  "lib/record.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    function parseMaybeJSON(raw) {
      if (raw == null) return null;
      if (typeof raw === "object") return raw;
      try {
        return JSON.parse(String(raw));
      } catch (e) {
        return null;
      }
    }
    var INSTALL_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const R = G.__autoTestRecorder || (G.__autoTestRecorder = { installed: false, events: [], startedAt: 0 })
  if (!R.installed) {
    R.installed = true
    R.events = []
    R.startedAt = Date.now()
    const push = (type, e) => {
      const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
      if (!t) return
      R.events.push({ t: Date.now(), type, x: t.clientX, y: t.clientY })
      if (R.events.length > 6000) R.events.splice(0, 3000) // \u9632\u957F\u5F55\u5236\u6491\u7206\u5185\u5B58
    }
    try {
      if (typeof wx === 'undefined' || !wx.onTouchStart) return JSON.stringify({ ok: false, reason: 'no wx touch API' })
      wx.onTouchStart((e) => push('start', e))
      wx.onTouchMove((e) => push('move', e))
      wx.onTouchEnd((e) => push('end', e))
      if (wx.onTouchCancel) wx.onTouchCancel((e) => push('cancel', e))
    } catch (e) {
      return JSON.stringify({ ok: false, reason: String(e && e.message) })
    }
  }
  return JSON.stringify({ ok: true, installed: true, events: R.events.length, startedAt: R.startedAt })
})()`;
    var READ_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (!R) return JSON.stringify({ ok: false, reason: '\u672A\u5F00\u59CB\u5F55\u5236' })
  const probe = (G && G.__autoTestProbe) || null
  return JSON.stringify({
    ok: true,
    events: R.events,
    startedAt: R.startedAt,
    probeTouch: (probe && probe.touches && probe.touches.length) ? probe.touches[probe.touches.length - 1] : null
  })
})()`;
    var CLEAR_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (R) { R.events = []; R.startedAt = 0; R.installed = false }
  return JSON.stringify({ ok: true })
})()`;
    var RESET_EVENTS_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (R) { R.events = []; R.startedAt = Date.now() }
  return JSON.stringify({ ok: true })
})()`;
    async function evalJSON(driver, expr) {
      return parseMaybeJSON(await driver.eval(expr));
    }
    function classifyActions(events) {
      const actions = [];
      let cur = null;
      for (const e of events || []) {
        if (e.type === "start") {
          cur = { t0: e.t, x0: e.x, y0: e.y, lastX: e.x, lastY: e.y, moved: 0 };
        } else if (e.type === "move" && cur) {
          cur.moved = Math.max(cur.moved, Math.hypot(e.x - cur.x0, e.y - cur.y0));
          cur.lastX = e.x;
          cur.lastY = e.y;
        } else if ((e.type === "end" || e.type === "cancel") && cur) {
          const dt = e.t - cur.t0;
          const x = Math.round(cur.x0);
          const y = Math.round(cur.y0);
          if (cur.moved > 12) {
            actions.push({ type: "drag", fromX: x, fromY: y, toX: Math.round(cur.lastX), toY: Math.round(cur.lastY), t: cur.t0 });
          } else if (dt >= 500 && e.type === "end") {
            actions.push({ type: "longPress", x, y, holdMs: Math.min(3e3, dt), t: cur.t0 });
          } else if (e.type === "end") {
            actions.push({ type: "tap", x, y, t: cur.t0 });
          }
          cur = null;
        }
      }
      actions.forEach((a, i) => {
        a.i = i;
      });
      return actions;
    }
    async function startRecord(driver) {
      await driver.ensureTapMapping().catch(() => null);
      const installed = await evalJSON(driver, INSTALL_EXPR);
      if (!installed || !installed.ok) {
        return { ok: false, reason: installed && installed.reason || "\u5B89\u88C5\u8BB0\u5F55\u5668\u5931\u8D25" };
      }
      await evalJSON(driver, RESET_EVENTS_EXPR);
      return {
        ok: true,
        recording: true,
        hint: '\u73B0\u5728\u5728\u6A21\u62DF\u5668\u91CC\u4EBA\u5DE5\u64CD\u4F5C\uFF1B\u5B8C\u6210\u540E wxgame_record {action:"stop"} \u5BFC\u51FA\uFF08\u5355 case \u5EFA\u8BAE 60 \u6B65\u5185\uFF0C\u4E0E\u5B98\u65B9\u5F55\u5236\u63D2\u4EF6\u4E00\u81F4\uFF09\u3002\u56DE\u653E\u5750\u6807\u5373\u6E38\u620F\u5750\u6807\uFF0Cwxgame_replay \u76F4\u63A5\u53EF\u7528'
      };
    }
    async function statusRecord(driver) {
      const r = await evalJSON(driver, READ_EXPR);
      if (!r || !r.ok) return { recording: false };
      return { recording: true, events: r.events.length, startedAt: r.startedAt };
    }
    async function stopRecord(driver) {
      const r = await evalJSON(driver, READ_EXPR);
      if (!r || !r.ok) return { ok: false, reason: "\u672A\u5728\u5F55\u5236\u72B6\u6001" };
      const rec = r.events || [];
      const actions = classifyActions(rec);
      const file = path.join(driver.artifactsDir, "traces", "record-" + stamp() + ".json");
      const data = {
        kind: "record",
        at: (/* @__PURE__ */ new Date()).toISOString(),
        events: rec.length,
        durationMs: rec.length ? rec[rec.length - 1].t - rec[0].t : 0,
        actions
      };
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
      } catch (e) {
        return { ok: false, reason: "\u5199\u5165\u5931\u8D25: " + e.message };
      }
      await evalJSON(driver, CLEAR_EXPR);
      return {
        ok: true,
        actions: actions.length,
        events: rec.length,
        durationMs: data.durationMs,
        file,
        preview: actions.slice(0, 10),
        hint: actions.length ? '\u7528 wxgame_replay {file:"' + path.relative(driver.artifactsDir, file) + '"} \u56DE\u653E\uFF1B\u56DE\u653E\u524D\u53EF\u52A0 wxgame_trace \u6355\u6349\u5F02\u5E38' : "\u5F55\u5230\u4E86 0 \u4E2A\u5B8C\u6574\u624B\u52BF\uFF08\u53EA\u6709 move \u6CA1\u6709\u6210\u5BF9 start/end\uFF09"
      };
    }
    async function start2(driver) {
      return startRecord(driver);
    }
    async function stop(driver) {
      return stopRecord(driver);
    }
    module2.exports = { start: start2, stop, statusRecord, classifyActions, stamp };
  }
});

// lib/export-test.js
var require_export_test = __commonJS({
  "lib/export-test.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    function stamp(d = /* @__PURE__ */ new Date()) {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    function jsStr(s) {
      return JSON.stringify(String(s));
    }
    function num(n) {
      return isFinite(n) ? String(Math.round(n * 100) / 100) : "0";
    }
    function stepToCode(step, i) {
      const label = `await c.setLabel("s${i}_${step.type}")`;
      switch (step.type) {
        case "findImage": {
          const lines = [];
          if (step.template) {
            const v = step.as || "tpl" + i;
            lines.push(`let ${v} = await c.findImg(${jsStr(step.template)})`);
            lines.push(`c.assertImgSelector(${v}, ${jsStr(step.message || "findImage " + v)})`);
          } else {
            lines.push(`// findImage\uFF08clip \u622A\u53D6\u6A21\u677F\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u5148\u7528\u622A\u56FE\u4FDD\u5B58\u6A21\u677F\uFF0C\u518D c.findImg("<\u6A21\u677F\u76F8\u5BF9\u8DEF\u5F84>")`);
          }
          return lines.join("\n");
        }
        case "tap": {
          if (step.use) {
            return `${label}
await ${step.use}.tap() // \u5F15\u7528\u4E0A\u4E00\u6B65 findImage/nodeFind \u4FDD\u5B58\u7684\u53D8\u91CF`;
          }
          return `${label}
await c.tap(${num(step.x)}, ${num(step.y)}, false) // false = \u7EDD\u5BF9\u5750\u6807\uFF08\u6E38\u620F\u5750\u6807\u7CFB\uFF09`;
        }
        case "longPress":
          return `${label}
// longPress \u5B98\u65B9 JS API \u65E0\u957F\u6309\uFF1A\u4EE5\u70B9\u51FB\u8FD1\u4F3C\uFF0C\u9700\u957F\u6309\u8BED\u4E49\u65F6\u6539\u7528\u8282\u70B9\u6309\u538B\u6216\u8865\u5145\u81EA\u5B9A\u4E49\u5B9E\u73B0
await c.tap(${num(step.x)}, ${num(step.y)}, false)`;
        case "drag":
          return `${label}
await c.swipe(${num(step.fromX)}, ${num(step.fromY)}, ${num(step.toX)}, ${num(step.toY)}, false)`;
        case "nodeFind": {
          if (!step.path) {
            return `// nodeFind\uFF08\u6309 name/type \u67E5\u627E\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u5728\u5F00\u53D1\u8005\u5DE5\u5177 Game Inspector \u91CC\u9009\u4E2D\u8BE5\u8282\u70B9\uFF0C\u628A Path \u586B\u5230 findPath`;
          }
          const v = step.as || "ns" + i;
          return `${label}
let ${v} = await c.findPath(${jsStr(step.path)})`;
        }
        case "nodeTap": {
          if (!step.path) {
            return `// nodeTap\uFF08\u6309 name \u67E5\u627E\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u6362\u6210 path \u5F62\u5F0F\uFF08Game Inspector \u9009\u4E2D\u8282\u70B9\u590D\u5236 Path\uFF09`;
          }
          return `${label}
let ns${i} = await c.findPath(${jsStr(step.path)})
await ns${i}.tap()`;
        }
        case "assertNode": {
          if (!step.path) {
            return `// assertNode\uFF08\u6309 name/type \u65AD\u8A00\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u6362\u6210 path \u5F62\u5F0F\u540E\u7528 assertNodeSelector`;
          }
          return `let ns${i} = await c.findPath(${jsStr(step.path)})
c.assertNodeSelector(ns${i}, ${jsStr(step.message || step.path)})`;
        }
        case "waitFor":
          return `// waitFor\uFF08\u8868\u8FBE\u5F0F\u7B49\u5F85\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u6539\u7528 c.waitForNode("<nodePath>", 1000, 5)\uFF0C\u6216\u4FDD\u7559\u56FA\u5B9A\u7B49\u5F85
await c.sleep(${step.timeoutMs || 5e3})`;
        case "assert":
          return `// assert\uFF08\u8868\u8FBE\u5F0F\u65AD\u8A00\uFF09\u65E0\u6CD5\u76F4\u63A5\u5BFC\u51FA\uFF1A\u6539\u7528 c.assertNodeSelector(ns, ${jsStr(step.message || step.expr)})\uFF0C\u6216\u8F6C\u6210\u8282\u70B9\u5B58\u5728\u6027\u68C0\u67E5`;
        case "state":
        case "eval":
          return `// ${step.type}\uFF1A\u4E91\u6D4B\u8FD0\u884C\u73AF\u5883\u91CC\u6CA1\u6709\u6C42\u503C\u901A\u9053\uFF0C\u672C\u6B65\u53EA\u505A\u6CE8\u91CA\u4FDD\u7559`;
        case "sleep":
          return `await c.sleep(${step.ms || 500})`;
        default:
          return null;
      }
    }
    function exportMinigametest(steps, { title = "exported case" } = {}) {
      const list = Array.isArray(steps) ? steps : [];
      const body = [];
      const unmapped = [];
      list.forEach((step, i) => {
        const code2 = stepToCode(step, i);
        if (code2 == null) {
          unmapped.push({ i, type: step.type });
          body.push(`// \u6B65\u9AA4 #${i}\uFF08${step.type}\uFF09\u65E0\u5BF9\u5E94\u5B98\u65B9 API\uFF0C\u5DF2\u8DF3\u8FC7`);
          return;
        }
        body.push(`// #${i} ${step.type}`);
        body.push(code2);
      });
      const code = `// \u7531 wechat-minigame-autotest \u5BFC\u51FA\uFF1A${title}
// \u751F\u6210\u65F6\u95F4\uFF1A${(/* @__PURE__ */ new Date()).toISOString()}
// \u7528\u6CD5\uFF1A
//   1. path/to/cli auto --project <\u5C0F\u6E38\u620F\u5DE5\u7A0B> --auto-port 9421
//   2. node test.js -t ide -p 9421
// \u6216\u4E0A\u4F20\u5230\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u300C\u4E91\u6D4B\u8BD5\u670D\u52A1 \u2192 \u81EA\u5B9A\u4E49\u6D4B\u8BD5\u300D\u5728\u771F\u673A\u4E0A\u6267\u884C
// \u4F9D\u8D56\u5B98\u65B9\u6D4B\u8BD5\u6846\u67B6 mini_game_test\uFF08\u8BE6\u89C1\u6587\u6863 minigame-testtool/api/javascript\uFF09
const mini_game_test = require("mini_game_test")
const BaseCase = mini_game_test.BaseCase
const logger = mini_game_test.logger

class Test extends BaseCase {
  async run(c) {
    logger.info("start")
${body.map((l) => l.split("\n").map((x) => "    " + x).join("\n")).join("\n")}
    logger.info("end")
  }
}

const t = new Test()
t.start()
`;
      return { code, unmapped, steps: list.length, mapped: list.length - unmapped.length };
    }
    function saveExport(driver, code, meta, name) {
      const file = path.join(driver.artifactsDir, "exports", name || "minigametest-" + stamp() + ".js");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, code);
      return { file, ...meta };
    }
    module2.exports = { exportMinigametest, saveExport, stamp };
  }
});

// lib/prompts.js
var require_prompts = __commonJS({
  "lib/prompts.js"(exports2, module2) {
    var SMOKE = `\u5BF9\u5F53\u524D\u8FD0\u884C\u7684\u5FAE\u4FE1\u5C0F\u6E38\u620F\u505A\u5192\u70DF\u6D4B\u8BD5\uFF08\u4E0D\u4FEE\u6539\u5B58\u6863\u3001\u4E0D\u6539\u8BBE\u5907\u914D\u7F6E\uFF09\uFF1A

1. wxgame_attach \u5EFA\u7ACB\u8FDE\u63A5\uFF0C\u786E\u8BA4\u5DF2\u9644\u7740\u5230\u5C0F\u6E38\u620F\u6E32\u67D3\u9875\u3002
2. wxgame_trace {action:"start"} \u5F00\u59CB\u6536\u96C6\u5F02\u5E38\u3002
3. \u7528 wxgame_run \u4E00\u6B21\u6267\u884C\u5B8C\u6574\u6D41\u7A0B\uFF08\u6700\u591A 8 \u6B65\uFF09\uFF1Ascreenshot \u843D\u76D8 \u2192 state \u8BFB\u53D6\u72B6\u6001 \u2192 waitFor \u7B49\u5F85\u53EF\u4EA4\u4E92 \u2192 findImage \u627E\u5F00\u59CB\u6309\u94AE\uFF08as \u4FDD\u5B58\u4E3A\u53D8\u91CF\uFF09\u2192 tap \u70B9\u51FB\uFF08use \u5F15\u7528\u53D8\u91CF\uFF09\u2192 waitFor \u7B49\u5F85\u8FDB\u5165\u4E3B\u754C\u9762 \u2192 assert \u65AD\u8A00\u72B6\u6001\u3002\u6B65\u9AA4\u5931\u8D25\u65F6\u5148\u770B\u5931\u8D25\u622A\u56FE\uFF0C\u518D\u51B3\u5B9A\u91CD\u8BD5\u6216\u62A5\u544A\u3002
4. wxgame_trace {action:"get"} \u8BFB\u53D6\u5F02\u5E38\uFF08\u9ED8\u8BA4 20 \u6761\uFF0ChasMore \u4E3A true \u65F6\u7528 nextOffset \u7EED\u53D6\uFF09\u3002
5. \u6709\u5F02\u5E38\u65F6 wxgame_analyze \u505A\u5F52\u56E0\uFF0C\u6700\u540E wxgame_report \u751F\u6210\u62A5\u544A\u3002

\u8F93\u51FA\uFF1A\u901A\u8FC7 / \u5931\u8D25\u3001\u5931\u8D25\u6B65\u9AA4\u4E0E\u622A\u56FE\u8DEF\u5F84\u3001\u5F02\u5E38\u6570\u91CF\u4E0E\u6458\u8981\u3001\u62A5\u544A\u8DEF\u5F84\u3002`;
    var REGRESSION = `\u5BF9\u5F53\u524D\u8FD0\u884C\u7684\u5FAE\u4FE1\u5C0F\u6E38\u620F\u505A\u6807\u51C6\u56DE\u5F52\uFF1A

1. wxgame_attach\uFF1B\u7528 wxgame_state \u786E\u8BA4\u80FD\u8BFB\u5230\u6E38\u620F\u72B6\u6001\u3002\u8BFB\u4E0D\u5230\u65F6\u6309\u6E38\u620F\u67B6\u6784\u4F20 stateExpr / gameOverExpr / playerExpr \u6216 actionProfile\uFF08\u914D\u7F6E\u4F1A\u88AB wxgame_ci \u7EE7\u627F\uFF09\u3002
2. wxgame_autoplay \u81EA\u52A8\u6E38\u73A9 30 \u79D2\uFF08\u9ED8\u8BA4\u53EA\u56DE\u6458\u8981\uFF0C\u660E\u7EC6\u89C1 detailFile\uFF09\u3002
3. wxgame_explore \u8986\u76D6\u7387\u589E\u76CA\u63A2\u7D22 20 \u79D2\uFF1B\u9700\u8981\u5230\u8FBE\u6DF1\u5C42\u72B6\u6001\u65F6\u52A0 goal:{expr:"<\u76EE\u6807\u8FBE\u6210\u7684\u8868\u8FBE\u5F0F>"}\u3002
4. wxgame_coverage {action:"get"} \u67E5\u770B\u8986\u76D6\u7387\u3002
5. wxgame_perf {action:"compare"} \u4E0E\u6027\u80FD\u57FA\u7EBF\u5BF9\u6BD4\uFF1B\u6CA1\u6709\u57FA\u7EBF\u65F6\u5148 {action:"baseline"} \u5EFA\u7ACB\u3002
6. wxgame_analyze \u5F52\u56E0\u5F02\u5E38\uFF1Bwxgame_report \u751F\u6210 HTML + JUnit \u62A5\u544A\u3002

\u5224\u5B9A\uFF1Aautoplay / explore \u7684 anomalyCount \u4E3A 0\u3001\u6027\u80FD\u65E0\u56DE\u9000\u89C6\u4E3A\u901A\u8FC7\u3002
\u8F93\u51FA\uFF1A\u901A\u8FC7 / \u5931\u8D25\u3001\u5F02\u5E38\u805A\u7C7B\u6458\u8981\u3001\u8986\u76D6\u7387\u589E\u91CF\u3001\u6027\u80FD\u5BF9\u6BD4\u3001\u62A5\u544A\u8DEF\u5F84\u3002`;
    var PREFLIGHT = `\u5BF9\u5F53\u524D\u8FD0\u884C\u7684\u5FAE\u4FE1\u5C0F\u6E38\u620F\u505A\u4E0A\u7EBF\u524D\u81EA\u68C0\uFF0C\u6309\u987A\u5E8F\u6267\u884C\u5E76\u6C47\u603B\u7ED3\u679C\uFF1A

1. wxgame_attach\uFF1Bwxgame_preflight {action:"startup"} \u68C0\u67E5\u5FC5\u9700 wx API\u3001\u57FA\u7840\u5E93\u7248\u672C\u3001\u9996\u5E27\u4E0E\u9996\u5C4F\u8017\u65F6\u3002
2. wxgame_ci \u8DD1\u5B8C\u6574\u6D41\u6C34\u7EBF\uFF08\u73A9\u6CD5\u53C2\u6570\u7EE7\u627F\u6700\u8FD1\u7684 autoplay / explore \u914D\u7F6E\uFF09\u3002
3. \u7F51\u7EDC\uFF1Awxgame_network {action:"start"} \u2192 wxgame_autoplay 30 \u79D2 \u2192 {action:"stop"} \u67E5\u770B\u5931\u8D25\u8BF7\u6C42\uFF1B\u518D {action:"emulate", latencyMs:800} \u5F31\u7F51\u4E0B\u91CD\u5F00\u4E00\u5C40 \u2192 {action:"restore"}\u3002
4. \u6027\u80FD\uFF1Awxgame_perf {action:"frames"} \u770B\u5E27\u7A33\u5B9A\u6027\uFF08P95/P99\u3001\u957F\u5E27\u5360\u6BD4\uFF09\uFF1B{action:"throttle", rate:4} \u6A21\u62DF\u4F4E\u7AEF\u673A\u540E\u8DD1 wxgame_autoplay\uFF0C\u518D {action:"compare"}\uFF1B\u6700\u540E {action:"throttle", rate:1} \u6062\u590D\u3002
5. \u7A33\u5B9A\u6027\uFF1Awxgame_soak {seconds:60, leakCheck:true} \u68C0\u67E5\u5185\u5B58\u8D8B\u52BF\u4E0E\u76D1\u542C\u5668/\u5B9A\u65F6\u5668\u6CC4\u6F0F\u3002
6. \u751F\u547D\u5468\u671F\uFF1Awxgame_lifecycle {action:"install"}\uFF0C\u7136\u540E\u9010\u4E2A trigger hide / show / memoryWarning / windowResize\u3002
7. \u9002\u914D\uFF1Awxgame_emulate {action:"safeArea", elements:[...\u4E3B\u8981\u6309\u94AE]} \u68C0\u67E5\u80F6\u56CA\u6309\u94AE\u906E\u6321\uFF1B\u6709\u89C6\u89C9\u57FA\u7EBF\u65F6\u7528 wxgame_visual_check \u5BF9\u6BD4\u3002
8. wxgame_report \u751F\u6210\u62A5\u544A\u3002

\u8F93\u51FA\uFF1A\u4E0A\u7EBF\u7ED3\u8BBA\uFF08\u53EF\u4E0A\u7EBF / \u6709\u6761\u4EF6\u4E0A\u7EBF / \u963B\u65AD\uFF09\u3001\u963B\u65AD\u9879\u4E0E\u9AD8\u4F18\u5148\u7EA7\u95EE\u9898\u3001\u5404\u9879\u68C0\u67E5\u7ED3\u679C\u3001\u62A5\u544A\u8DEF\u5F84\u3002`;
    var DEEP = `\u5BF9\u5F53\u524D\u8FD0\u884C\u7684\u5FAE\u4FE1\u5C0F\u6E38\u620F\u505A\u6DF1\u5EA6\u4E13\u9879\u6D4B\u8BD5\uFF08\u6545\u969C\u6CE8\u5165\u7C7B\u64CD\u4F5C\u5B8C\u6210\u540E\u90FD\u8981\u8FD8\u539F\uFF09\uFF1A

1. wxgame_attach\uFF1Bwxgame_trace {action:"start"}\u3002
2. \u8D44\u6E90\u52A0\u8F7D\u5931\u8D25\uFF1Awxgame_network {action:"injectFail", urlPattern:"\\\\.png(\\\\?|$)", resourceType:"Image"} \u540E\u91CD\u8F7D\u9875\u9762\uFF0Cwxgame_trace \u68C0\u67E5\u662F\u5426\u767D\u5C4F / \u5D29\u6E83\uFF1B\u97F3\u9891\u3001\u914D\u7F6E\u5404\u91CD\u590D\u4E00\u6B21\uFF1B\u6700\u540E {action:"restore"}\u3002
3. wx API \u6545\u969C\uFF1Awxgame_inject {action:"wxApi", apis:["login"], mode:"fail"} \u89E6\u53D1\u767B\u5F55\u6D41\u7A0B\uFF0C\u518D\u7528 {action:"calls"} \u770B\u8C03\u7528\uFF1B{action:"restore"}\u3002
4. \u652F\u4ED8 / \u5E7F\u544A / \u5206\u4EAB\u6C99\u7BB1\uFF1Awxgame_inject {action:"sandbox", kind:"pay", result:"success"} \u89E6\u53D1\u4E00\u6B21\uFF0C\u518D\u7528 result:"fail" / "cancel" \u5404\u89E6\u53D1\u4E00\u6B21\uFF1B\u7528 {action:"calls"} \u6838\u5BF9\u5165\u53C2\uFF1B{action:"restore"}\u3002
5. \u65F6\u949F\u5FEB\u8FDB\uFF1Awxgame_inject {action:"clock", rate:60} \u7B49\u5F85 10 \u79D2\u540E\u8BFB\u53D6\u72B6\u6001\u9A8C\u8BC1\u79BB\u7EBF\u6536\u76CA\uFF1B{action:"restore", scope:"clock"}\u3002
6. \u5B58\u6863\u517C\u5BB9\uFF1Awxgame_inject {action:"storage", storageMode:"backup"} \u2192 {storageMode:"set", data:{...\u65E7\u7248\u5B58\u6863}} \u2192 \u91CD\u8F7D\u68C0\u67E5\uFF1B{storageMode:"restore"}\uFF1B\u518D\u505A {storageMode:"corrupt"} \u2192 \u91CD\u8F7D\u68C0\u67E5\u662F\u5426\u5D29\u6E83 \u2192 {storageMode:"restore"}\u3002
7. \u7F51\u7EDC\u5F55\u5236\u56DE\u653E\uFF1Awxgame_network {action:"record"} \u2192 \u81EA\u52A8\u6E38\u73A9 20 \u79D2 \u2192 {action:"recordStop"} \u2192 {action:"replay", file:"<\u5F55\u5236\u6587\u4EF6>"} \u2192 \u91CD\u8F7D\u9A8C\u8BC1\u7ED3\u679C\u786E\u5B9A\uFF1B{action:"restore"}\u3002
8. \u6DF1\u5C42\u72B6\u6001\uFF1Awxgame_explore {goal:{expr:"<\u6DF1\u5C42\u76EE\u6807>"}}\u3002
9. \u8F93\u5165\u9C81\u68D2\u6027\uFF1Awxgame_fuzz 15 \u79D2\u3002
10. \u6A2A\u7AD6\u5C4F\uFF1Awxgame_emulate {action:"rotate"} \u540E\u68C0\u67E5\u753B\u9762\u4E0E\u5E03\u5C40\uFF0C\u518D {action:"restore"}\u3002
11. wxgame_analyze\uFF1Bwxgame_report\u3002

\u8F93\u51FA\uFF1A\u6BCF\u4E2A\u4E13\u9879\u7684\u7ED3\u8BBA\u3001\u53D1\u73B0\u7684\u95EE\u9898\u4E0E\u590D\u73B0\u6B65\u9AA4\u3001\u672A\u8986\u76D6\u9879\u53CA\u539F\u56E0\u3001\u62A5\u544A\u8DEF\u5F84\u3002`;
    var LIST = [
      { name: "smoke", title: "\u5192\u70DF\u6D4B\u8BD5", description: "\u53EA\u8BFB\u5192\u70DF\uFF1A\u9644\u7740 \u2192 \u6279\u91CF\u6267\u884C\u4E3B\u6D41\u7A0B \u2192 \u5F02\u5E38\u68C0\u67E5 \u2192 \u62A5\u544A", text: SMOKE },
      { name: "regression", title: "\u6807\u51C6\u56DE\u5F52", description: "\u81EA\u52A8\u6E38\u73A9 + \u63A2\u7D22 + \u8986\u76D6\u7387 + \u6027\u80FD\u5BF9\u6BD4 + \u5F52\u56E0\u62A5\u544A", text: REGRESSION },
      { name: "preflight", title: "\u4E0A\u7EBF\u524D\u81EA\u68C0", description: "\u542F\u52A8\u68C0\u67E5 + CI \u6D41\u6C34\u7EBF + \u7F51\u7EDC\u5F31\u7F51 + \u5E27\u7A33\u5B9A\u6027\u4E0E\u4F4E\u7AEF\u673A + \u957F\u7A33\u6CC4\u6F0F + \u751F\u547D\u5468\u671F + \u5B89\u5168\u533A", text: PREFLIGHT },
      { name: "deep", title: "\u6DF1\u5EA6\u4E13\u9879\u6D4B\u8BD5", description: "\u8D44\u6E90\u5931\u8D25\u6CE8\u5165\u3001wx API \u6545\u969C\u3001\u652F\u4ED8/\u5E7F\u544A/\u5206\u4EAB\u6C99\u7BB1\u3001\u65F6\u949F\u5FEB\u8FDB\u3001\u5B58\u6863\u517C\u5BB9\u3001\u5F55\u5236\u56DE\u653E\u3001\u76EE\u6807\u5BFC\u5411\u63A2\u7D22\u3001\u6A21\u7CCA\u6D4B\u8BD5\u3001\u6A2A\u7AD6\u5C4F", text: DEEP }
    ];
    function list() {
      return LIST.map(({ name, title, description }) => ({ name, title, description, arguments: [] }));
    }
    function get(name) {
      const p = LIST.find((x) => x.name === name);
      if (!p) return null;
      return {
        ...p,
        messages: [{ role: "user", content: { type: "text", text: p.text } }]
      };
    }
    module2.exports = { list, get };
  }
});

// server.js
var require_server = __commonJS({
  "server.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var readline = require("readline");
    var { GameDriver, sleep, safeWritePath, fitAffine } = require_driver();
    var { waitForTarget } = require_cdp();
    var { decode, stitchPngs } = require_matcher();
    var { runAutoplay } = require_autoplay();
    var { Tracer } = require_tracer();
    var { SourceResolver } = require_sourcemap();
    var { CoverageCollector } = require_coverage();
    var { runExplore, replayActions, getLastGraph } = require_explore();
    var { writeReport, analyzeRun } = require_report();
    var { PerfSampler, baselinePath, loadBaseline, saveBaseline, comparePerf, setCpuThrottle, getCpuThrottle, profileCpu } = require_perf();
    var { analyzeImage } = require_vision();
    var { runSession } = require_pipeline();
    var { diffPng } = require_diff();
    var { NetworkMonitor } = require_network();
    var { InvariantEngine, BUILTIN } = require_invariants();
    var stategraph = require_stategraph();
    var { runFuzz } = require_fuzz();
    var { runSoak } = require_soak();
    var lifecycle = require_lifecycle();
    var { runPreflight } = require_preflight();
    var checkpoint = require_checkpoint();
    var emulate = require_emulate();
    var screencast = require_screencast();
    var inject = require_inject();
    var archive = require_archive();
    var { runSteps } = require_run();
    var behavior = require_behavior();
    var design = require_design();
    var { measureFrames } = require_frame_stats();
    var nodes = require_nodes();
    var record = require_record();
    var { exportMinigametest, saveExport } = require_export_test();
    var PROMPTS = require_prompts();
    var SERVER_NAME = "wechat-minigame-autotest";
    var SERVER_VERSION = "2.4.0";
    var TOOL_DIR = /[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : __dirname;
    var driver = null;
    var tracer = null;
    var resolver = null;
    var coverage = null;
    var lastRun = null;
    var lastPerf = null;
    var visualFindings = [];
    var networkMonitor = null;
    var invariants = new InvariantEngine();
    function resetAnalyzers() {
      try {
        if (resolver) resolver.dispose();
      } catch (e) {
      }
      tracer = null;
      resolver = null;
      coverage = null;
      lastPerf = null;
      visualFindings = [];
      networkMonitor = null;
      invariants = new InvariantEngine();
    }
    function ensureLastRun(mode) {
      if (!lastRun) {
        lastRun = {
          run: {
            at: (/* @__PURE__ */ new Date()).toISOString(),
            mode: mode || "diagnostic",
            durationMs: 0,
            anomalies: [],
            anomalyCount: 0,
            anomalyKinds: []
          },
          anomalies: [],
          trace: [],
          coverage: null,
          perf: null
        };
      }
      return lastRun;
    }
    function mergeAnomalies(list) {
      if (!list || !list.length) return 0;
      const lr = ensureLastRun("diagnostic");
      const keyOf = (a) => [a.kind, a.message || a.brief || "", a.url || ""].join("|");
      const seen = new Set(lr.anomalies.map(keyOf));
      let added = 0;
      for (const a of list) {
        const k = keyOf(a);
        if (seen.has(k)) continue;
        seen.add(k);
        lr.anomalies.push(a);
        added += 1;
      }
      lr.run.anomalies = lr.anomalies;
      lr.run.anomalyCount = lr.anomalies.length;
      lr.run.anomalyKinds = [...new Set(lr.anomalies.map((a) => a.kind))];
      return added;
    }
    function attachSection(key, value, anomalies) {
      const lr = ensureLastRun(value && value.mode ? value.mode : "diagnostic");
      lr.run[key] = value;
      if (anomalies && anomalies.length) mergeAnomalies(anomalies);
      return lr;
    }
    function appendLifecycle(item) {
      const lr = ensureLastRun("lifecycle");
      const list = Array.isArray(lr.run.lifecycle) ? lr.run.lifecycle : [];
      list.push(item);
      lr.run.lifecycle = list;
      if (item.anomalies && item.anomalies.length) mergeAnomalies(item.anomalies);
      return lr;
    }
    async function ensureNetwork(d) {
      if (!networkMonitor) {
        networkMonitor = new NetworkMonitor(d);
        await networkMonitor.start();
      }
      return networkMonitor;
    }
    function getInvariants() {
      if (!invariants) invariants = new InvariantEngine();
      return invariants;
    }
    async function getResolver(d) {
      if (!resolver || resolver.client !== d.cdp) {
        resolver = new SourceResolver(d.cdp, {});
        await resolver.start().catch(() => null);
      }
      return resolver;
    }
    function stamp() {
      const d = /* @__PURE__ */ new Date();
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    function baselineFor(d) {
      const artifactsDir = d && d.artifactsDir || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, "artifacts");
      const file = baselinePath(artifactsDir);
      return { file, baseline: loadBaseline(file) };
    }
    function recordVisual(list) {
      if (!list || !list.length) return;
      if (!lastRun) {
        visualFindings.push(...list);
        return;
      }
      if (!lastRun.visual) lastRun.visual = [];
      lastRun.visual.push(...list);
      visualFindings.push(...list);
      for (const v of list) {
        if (v.severity !== "error") continue;
        lastRun.anomalies.push({
          at: v.at || (/* @__PURE__ */ new Date()).toISOString(),
          t: Date.now(),
          kind: "visual_issue",
          brief: v.title,
          message: `${v.title}\uFF1A${v.detail || ""}`,
          severity: "error",
          source: v.source || "vision",
          region: v.region || null,
          screenshot: v.screenshot || null
        });
      }
      const run = lastRun.run;
      if (run) {
        run.anomalyCount = lastRun.anomalies.length;
        run.anomalyKinds = [...new Set(lastRun.anomalies.map((a) => a.kind))];
      }
    }
    async function ensureDriver(args = {}) {
      if (!driver) driver = new GameDriver({});
      await driver.settle();
      if (!driver.connected) {
        await driver.attach({
          calibrate: args.calibrate === true,
          contextExpr: args.contextExpr,
          installRender: true,
          projectRoot: args.projectRoot || null
        });
      }
      return driver;
    }
    function resolvePath(p) {
      if (!p) return p;
      if (path.isAbsolute(p)) return p;
      const candidates = [path.resolve(artifactsDirOf(), p), path.resolve(process.cwd(), p), path.resolve(TOOL_DIR, p)];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
      throw new Error("\u627E\u4E0D\u5230\u6587\u4EF6: " + p + "\uFF08\u76F8\u5BF9\u8DEF\u5F84\u4F1A\u4F9D\u6B21\u5C1D\u8BD5\u4EA7\u7269\u76EE\u5F55\u3001\u5F53\u524D\u76EE\u5F55\u4E0E\u5DE5\u5177\u76EE\u5F55\uFF09");
    }
    function jsonText(obj) {
      return { type: "text", text: JSON.stringify(obj) };
    }
    async function tapNode(d, node, args, flat) {
      const target = nodes.tapTarget(node);
      let hit = null;
      if (flat) hit = nodes.hitTest(flat, target.x, target.y);
      if (node.responsible === false && args.force !== true) {
        const err = new Error(
          "\u8282\u70B9 " + node.path + " \u4E8B\u4EF6\u4E0D\u53EF\u89E6\u8FBE\uFF08\u4E0D\u53EF\u89C1\u6216\u88AB\u4E0A\u5C42\u62E6\u622A\uFF09\uFF0C\u9884\u6D4B\u70B9\u51FB\u4E0D\u751F\u6548\u3002\u4F20 force:true \u5F3A\u5236\u70B9\u51FB\u3002"
        );
        err.detail = { node: nodes.compactNode(node), hitTest: hit };
        throw err;
      }
      await d.tapGame(target.x, target.y, { holdMs: args.holdMs });
      const out = {
        ok: true,
        x: target.x,
        y: target.y,
        node: nodes.compactNode(node),
        predictedHit: hit ? hit.hit : null
      };
      if (node.responsible === false) out.note = "force \u70B9\u51FB\uFF08\u8282\u70B9\u4E0D\u53EF\u89E6\u8FBE\uFF09";
      return { content: [jsonText(out)], structuredContent: out };
    }
    function compactRunSummary(s) {
      if (!s || typeof s !== "object") return s;
      const out = { ...s };
      delete out.trace;
      const anomalies = Array.isArray(out.anomalies) ? out.anomalies : [];
      out.anomalyPreview = anomalies.slice(0, 5).map((a) => ({ kind: a.kind, brief: a.brief || a.message || "" }));
      delete out.anomalies;
      if (Array.isArray(out.warnings)) out.warnings = out.warnings.slice(0, 10);
      if (out.coverageDelta && Array.isArray(out.coverageDelta.cells)) {
        const { cells, ...rest } = out.coverageDelta;
        out.coverageDelta = { ...rest, cellCount: cells.length };
      }
      if (out.stateGraph && Array.isArray(out.stateGraph.topTransitions)) {
        const { topTransitions, ...rest } = out.stateGraph;
        out.stateGraph = { ...rest, topTransitions: topTransitions.slice(0, 10), transitionCount: topTransitions.length };
      }
      for (const k of Object.keys(out)) {
        const v = out[k];
        if (Array.isArray(v) && v.length > 20 && k !== "warnings") out[k] = v.slice(0, 20);
      }
      return out;
    }
    async function trimRun(args, summary, label, extra = {}) {
      if (args.summaryOnly === false || !summary) return summary;
      let detailFile = null;
      try {
        const full = extra && Object.keys(extra).length ? { ...summary, ...extra } : summary;
        detailFile = driver.saveArtifact(`traces/${label}-${stamp()}.json`, Buffer.from(JSON.stringify(full, null, 2)));
      } catch (e) {
      }
      const out = compactRunSummary(summary);
      out.summaryOnly = true;
      out.detailFile = detailFile;
      return out;
    }
    function inlineKeyframeCount(args, summary) {
      if (!summary || !summary.screencast) return 0;
      if (args.inlineKeyframes != null) return Math.max(0, Number(args.inlineKeyframes) || 0);
      return summary.anomalyCount > 0 ? 1 : 0;
    }
    function screencastImages(res, count) {
      const frames = res && res.screencast && res.screencast.keyframes || [];
      return frames.slice(0, count).map((f) => {
        let data = "";
        try {
          data = fs.readFileSync(f.file).toString("base64");
        } catch (e) {
        }
        return data ? { type: "image", data, mimeType: "image/jpeg" } : null;
      }).filter(Boolean);
    }
    var GAMEPLAY_KEYS = [
      "stateExpr",
      "gameOverExpr",
      "playerExpr",
      "actionProfile",
      "dragFrom",
      "swipeChance",
      "longPressChance",
      "restartX",
      "restartY"
    ];
    var lastGameplay = {};
    function pickGameplay(args) {
      const out = {};
      for (const k of GAMEPLAY_KEYS) {
        if (args[k] !== void 0 && args[k] !== null && args[k] !== "") out[k] = args[k];
      }
      return out;
    }
    function rememberGameplay(args) {
      lastGameplay = { ...lastGameplay, ...pickGameplay(args) };
    }
    function inheritGameplay(args) {
      lastGameplay = { ...lastGameplay, ...pickGameplay(args) };
      return lastGameplay;
    }
    var GAMEPLAY_PARAMS = {
      stateExpr: { type: "string", description: "\u72B6\u6001\u8868\u8FBE\u5F0F\uFF1A\u8FD4\u56DE\u5BF9\u8C61\u4F5C\u4E3A\u6E38\u620F\u72B6\u6001\uFF08\u65E0 databus \u7684\u6E38\u620F\u7528\uFF09" },
      gameOverExpr: { type: "string", description: "\u5224\u65AD\u6E38\u620F\u7ED3\u675F\u7684\u8868\u8FBE\u5F0F\uFF08\u8FD4\u56DE\u5E03\u5C14\uFF09" },
      playerExpr: { type: "string", description: "\u8FD4\u56DE\u73A9\u5BB6\u4F4D\u7F6E {x,y,w,h} \u7684\u8868\u8FBE\u5F0F" },
      actionProfile: { type: "string", enum: ["generic", "shooter", "match3", "card", "runner", "idle"], description: "\u73A9\u6CD5\u753B\u50CF\uFF0C\u9ED8\u8BA4 generic" },
      dragFrom: { type: "string", enum: ["player", "cell", "random"], description: "\u62D6\u62FD\u8D77\u70B9\uFF0C\u9ED8\u8BA4\u6309\u73A9\u6CD5\u753B\u50CF" },
      swipeChance: { type: "number", description: "\u6ED1\u52A8\u6BD4\u4F8B 0~1\uFF0C\u9ED8\u8BA4\u6309\u73A9\u6CD5\u753B\u50CF" },
      longPressChance: { type: "number", description: "\u957F\u6309\u6BD4\u4F8B 0~1\uFF0C\u9ED8\u8BA4\u6309\u73A9\u6CD5\u753B\u50CF" },
      restartX: { type: "number", description: "\u91CD\u5F00\u6309\u94AE X\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u9ED8\u8BA4\u753B\u5E03\u4E2D\u5FC3" },
      restartY: { type: "number", description: "\u91CD\u5F00\u6309\u94AE Y\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u9ED8\u8BA4\u753B\u5E03\u9AD8\u5EA6 66%" }
    };
    var SCREENCAST_PARAMS = {
      screencast: {
        oneOf: [{ type: "boolean" }, { type: "object" }],
        description: "\u5F00\u542F\u5F55\u5C4F\u53D6\u8BC1\uFF1A\u7ED3\u675F\u540E\u53EA\u843D\u76D8\u5173\u952E\u5E27\uFF0C\u5F02\u5E38\u65F6\u523B\u7684\u5E27\u4F1A\u6807\u51FA\u3002\u9ED8\u8BA4 false"
      },
      inlineKeyframes: { type: "number", description: "\u5F55\u5C4F\u5F00\u542F\u65F6\u5185\u8054\u7684\u5173\u952E\u5E27\u6570\u91CF\uFF0C\u9ED8\u8BA4\u6709\u5F02\u5E38\u65F6 1 \u5F20" }
    };
    var SCHEMA_RUN = {
      type: "object",
      properties: {
        mode: { type: "string" },
        durationMs: { type: "number" },
        anomalyCount: { type: "number" },
        anomalyKinds: { type: "array", items: { type: "string" } },
        performance: { type: "object", additionalProperties: true },
        summaryOnly: { type: "boolean" },
        detailFile: { type: ["string", "null"] }
      },
      required: ["mode"],
      additionalProperties: true
    };
    var SCHEMA_OBJ = { type: "object", additionalProperties: true };
    var TOOLS = [
      {
        name: "wxgame_attach",
        description: "\u9644\u7740\u5230\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u91CC\u8FD0\u884C\u7684\u5C0F\u6E38\u620F\u6E32\u67D3\u9875\uFF08\u9700\u5DF2\u7528 --remote-debugging-port=9222 \u542F\u52A8\uFF09\u3002\u89E6\u63A7\u6620\u5C04\u81EA\u52A8\u6821\u51C6\uFF1A\u5148\u7528 canvas \u77E9\u5F62\u505A\u96F6\u89E6\u6478\u5148\u9A8C\uFF0C\u7B2C\u4E00\u6B21\u771F\u5B9E\u89E6\u6478\u65F6\u7528\u63A2\u9488\u56DE\u4F20\u6821\u9A8C\uFF1B\u504F\u5DEE\u8D85\u5BB9\u5DEE\u4F1A\u81EA\u52A8\u62DF\u5408\u4EFF\u5C04\u6620\u5C04\uFF08page = m\xB7game + t\uFF0C\u5B9E\u6D4B\u90E8\u5206\u5E03\u5C40\u5B58\u5728 ~0.94 \u7F29\u653E\u4E0E\u9519\u8BEF rect \u539F\u70B9\uFF09\u5E76\u91CD\u6D3E\u53D1\u672C\u6B21\u89E6\u6478\u3002",
        inputSchema: {
          type: "object",
          properties: {
            port: { type: "number", description: "CDP \u7AEF\u53E3\uFF0C\u9ED8\u8BA4 9222" },
            calibrate: { type: "boolean", description: "\u662F\u5426\u6821\u51C6\u89E6\u63A7\u504F\u79FB\uFF0C\u9ED8\u8BA4 true\uFF08\u4F18\u5148\u77E9\u5F62\u63A8\u5BFC\uFF0C\u4E0D\u70B9\u51FB\uFF09" },
            calibratePoint: {
              type: "object",
              description: "\u53EF\u9009\u6821\u51C6\u70B9\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u4EC5\u5728\u9700\u8981\u63A2\u9488\u70B9\u51FB\u6821\u51C6\u65F6\u4F7F\u7528",
              properties: { x: { type: "number" }, y: { type: "number" } }
            },
            contextExpr: {
              type: "string",
              description: "\u81EA\u5B9A\u4E49\u6E38\u620F\u4E0A\u4E0B\u6587\u8BC4\u5206\u8868\u8FBE\u5F0F\uFF08\u8FD4\u56DE\u6570\u5B57\u5206\u6570\uFF09\uFF0C\u7528\u4E8E\u975E GameGlobal \u67B6\u6784\u7684\u6E38\u620F"
            },
            projectRoot: {
              type: "string",
              description: "\u88AB\u6D4B\u5DE5\u7A0B\u6839\u76EE\u5F55\u3002\u9ED8\u8BA4\u4ECE\u5F00\u53D1\u8005\u5DE5\u5177\u5DE5\u7A0B\u7A97\u53E3\u81EA\u52A8\u89E3\u6790\uFF1B\u89E3\u6790\u4E0D\u5230\u65F6\u4EA7\u7269\u4F1A\u56DE\u9000\u5199\u5230\u5305\u76EE\u5F55 artifacts/"
            },
            artifactsDir: {
              type: "string",
              description: "\u4EA7\u7269\u76EE\u5F55\uFF08\u7EDD\u5BF9\u8DEF\u5F84\u6216\u76F8\u5BF9\u5F53\u524D\u76EE\u5F55\uFF09\u3002\u4F18\u5148\u7EA7\uFF1A\u672C\u53C2\u6570 > MINIGAME_ARTIFACTS_DIR > <\u88AB\u6D4B\u5DE5\u7A0B>/.wx-autotest/"
            }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            attached: { type: "boolean" },
            target: { type: "string" },
            canvas: { type: "string" },
            dpr: { type: "number" },
            touchOffset: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } } },
            projectRoot: { type: ["string", "null"] },
            artifactsDir: { type: "string" },
            state: { type: "object", additionalProperties: true }
          },
          required: ["attached"],
          additionalProperties: true
        },
        handler: async (args) => {
          if (args.port) {
            if (driver) await driver.close();
            driver = new GameDriver({ port: args.port, artifactsDir: args.artifactsDir });
            resetAnalyzers();
          } else if (driver && args.artifactsDir) {
            driver.explicitArtifactsDir = path.resolve(args.artifactsDir);
            driver.artifactsDir = driver.explicitArtifactsDir;
          }
          if (driver && args.projectRoot) driver.projectRoot = args.projectRoot;
          const d = await ensureDriver({ ...args, calibrate: false });
          let calibration = null;
          if (args.calibrate !== false) {
            calibration = await d.calibrate(args.calibratePoint ? { point: args.calibratePoint } : {});
          }
          const layout = await d.layout({ refresh: true });
          const state = await d.state();
          const out = {
            attached: true,
            target: d.cdp.target.url,
            canvas: `${layout.gameW}x${layout.gameH}`,
            dpr: layout.dpr,
            touchOffset: { x: layout.offsetX, y: layout.offsetY },
            calibration,
            context: typeof d.cdp.contextInfo === "function" ? d.cdp.contextInfo() : null,
            projectRoot: d.projectRoot || null,
            artifactsDir: d.artifactsDir,
            state
          };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_layout",
        description: "\u8BFB\u53D6\u6E38\u620F\u753B\u5E03\u5C3A\u5BF8\u3001\u50CF\u7D20\u5BC6\u5EA6\u4E0E\u89E6\u63A7\u5750\u6807\u504F\u79FB\u3002",
        inputSchema: {
          type: "object",
          properties: { refresh: { type: "boolean", description: "\u662F\u5426\u5F3A\u5236\u91CD\u65B0\u8BFB\u53D6\uFF0C\u9ED8\u8BA4 true" } }
        },
        outputSchema: {
          type: "object",
          properties: {
            gameW: { type: "number" },
            gameH: { type: "number" },
            dpr: { type: "number" },
            offsetX: { type: "number" },
            offsetY: { type: "number" },
            canvasRect: { type: ["object", "null"], additionalProperties: true }
          },
          required: ["gameW", "gameH"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const layout = await d.layout({ refresh: args.refresh !== false });
          return { content: [jsonText(layout)], structuredContent: layout };
        }
      },
      {
        name: "wxgame_node_tree",
        description: "\u8BFB\u53D6\u5F15\u64CE\u8282\u70B9\u6811\uFF08\u5BF9\u9F50\u5B98\u65B9 MiniGameTest \u7684 engineTest \u63A5\u5165\u89C4\u8303\uFF09\u3002\u6E38\u620F\u81EA\u5E26 engineTest \u76F4\u63A5\u8BFB\uFF1BCocos/Laya/Egret/Pixi \u672A\u9002\u914D\u65F6\u81EA\u52A8\u6CE8\u5165\u8FD0\u884C\u65F6\u9002\u914D\u5668\uFF08\u4E0D\u6539\u6E90\u7801\uFF09\u3002\u8BED\u4E49\u8282\u70B9\u6BD4\u622A\u56FE\u627E\u56FE\u66F4\u7A33\uFF0Cresponsible \u5B57\u6BB5\u53EF\u9884\u5224\u70B9\u51FB\u662F\u5426\u751F\u6548\u3002",
        inputSchema: {
          type: "object",
          properties: {
            depth: { type: "number", description: "\u5185\u8054\u56DE\u4F20\u7684\u6811\u6DF1\u5EA6\uFF0C\u9ED8\u8BA4 3\uFF08\u5B8C\u6574\u6811\u59CB\u7EC8\u843D\u76D8\uFF09" },
            includeInvisible: { type: "boolean", description: "\u7EDF\u8BA1\u662F\u5426\u5305\u542B\u4E0D\u53EF\u89C1\u8282\u70B9\uFF0C\u9ED8\u8BA4 true" },
            pixiExpr: { type: "string", description: 'Pixi \u6E38\u620F\u7684\u5E94\u7528\u5B9E\u4F8B\u6216\u821E\u53F0\u8868\u8FBE\u5F0F\uFF0C\u5982 "GameGlobal.app"\uFF1B\u5E94\u7528\u5B9E\u4F8B\u6302\u5728\u5168\u5C40\u65F6\u53EF\u4E0D\u4F20' },
            save: { type: "string", description: "\u843D\u76D8\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts \u76EE\u5F55 nodes/\uFF0C\u4E0D\u80FD\u542B ..\uFF09" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            available: { type: "boolean" },
            source: { type: ["string", "null"], description: "engine=\u5F15\u64CE\u81EA\u5E26 | injected-<\u5F15\u64CE>=\u8FD0\u884C\u65F6\u6CE8\u5165" },
            engine: { type: ["string", "null"] },
            nodeCount: { type: "number" },
            treeFile: { type: ["string", "null"] }
          },
          required: ["available"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          if (args.pixiExpr) d.pixiExpr = String(args.pixiExpr);
          const meta = await nodes.fetchTree(d);
          if (!meta.available) {
            const out2 = { available: false, reason: meta.reason, hint: '\u81EA\u7814/\u65E7\u5F15\u64CE\u65E0 engineTest \u65F6\u56DE\u9000\u56FE\u50CF/\u72B6\u6001\u901A\u9053\uFF08find_image / state\uFF09\uFF1BPixi \u6E38\u620F\u53EF\u4F20 pixiExpr \u6307\u5B9A\u5E94\u7528\u5B9E\u4F8B\uFF08\u5982 "GameGlobal.app"\uFF09' };
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          const flat = nodes.flatten(meta.tree, { includeInvisible: args.includeInvisible !== false });
          const stats = nodes.treeStats(flat);
          const treeFile = nodes.saveTree(d, { ...meta, ...stats, savedAt: (/* @__PURE__ */ new Date()).toISOString() }, meta.tree);
          const out = {
            available: true,
            source: meta.source,
            engine: meta.engine,
            ...stats,
            treeFile,
            tree: nodes.pruneTree(meta.tree, args.depth == null ? 3 : Math.max(0, Math.min(8, args.depth)))
          };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_node_find",
        description: "\u6309\u540D\u79F0/\u7C7B\u578B/\u53EF\u89C1/\u53EF\u89E6\u8FBE\u6761\u4EF6\u5728\u8282\u70B9\u6811\u91CC\u627E\u8282\u70B9\uFF0C\u8FD4\u56DE\u5E26 centerX/centerY \u7684\u5339\u914D\u5217\u8868\uFF08\u53EF\u76F4\u63A5\u4F5C\u4E3A tap \u5750\u6807\uFF0C\u6216 wxgame_run \u6B65\u9AA4\u91CC use \u5F15\u7528\uFF09\u3002name \u652F\u6301\u300C\u5305\u542B\u300D\u6216 /\u6B63\u5219/i \u4E24\u79CD\u5199\u6CD5\u3002",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "\u8282\u70B9\u540D\uFF0C\u5305\u542B\u5339\u914D\uFF1B/pattern/i \u8D70\u6B63\u5219" },
            type: { type: "string", description: "\u8BED\u4E49\u7C7B\u578B\uFF1Abutton/label/sprite/scrollView/editBox/toggle \u7B49" },
            class: { type: "string", description: "\u5F15\u64CE\u7C7B\u540D\uFF0C\u5305\u542B\u5339\u914D" },
            visible: { type: "boolean", description: "\u6309\u53EF\u89C1\u6027\u8FC7\u6EE4" },
            responsible: { type: "boolean", description: "\u6309\u4E8B\u4EF6\u53EF\u89E6\u8FBE\u8FC7\u6EE4\uFF08true=\u70B9\u4E86\u4F1A\u751F\u6548\uFF09" },
            limit: { type: "number", description: "\u6700\u591A\u8FD4\u56DE\u6761\u6570\uFF0C\u9ED8\u8BA4 20" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            count: { type: "number" },
            matches: { type: "array", items: { type: "object", additionalProperties: true } }
          },
          required: ["count"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const meta = await nodes.fetchTree(d);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || "") + "\u3002\u53EF\u5148 wxgame_node_tree \u67E5\u770B\u539F\u56E0\uFF0C\u6216\u56DE\u9000 find_image\u3002");
          const flat = nodes.flatten(meta.tree);
          const res = nodes.findNodes(flat, {
            name: args.name,
            type: args.type,
            class: args.class,
            visible: args.visible,
            responsible: args.responsible,
            limit: args.limit
          });
          const out = { ...res, source: meta.source, engine: meta.engine, totalNodes: flat.length };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_node_tap",
        description: "\u6309\u8282\u70B9\u540D\u6216\u8DEF\u5F84\u70B9\u51FB\uFF1A\u81EA\u52A8\u53D6\u8282\u70B9\u4E2D\u5FC3\uFF08\u6E38\u620F\u5750\u6807\uFF09\u3002\u9ED8\u8BA4\u8981\u6C42\u8282\u70B9\u4E8B\u4EF6\u53EF\u89E6\u8FBE\uFF08responsible\uFF09\uFF0C\u88AB\u6D6E\u5C42\u906E\u6321/\u4E0D\u53EF\u89C1\u4F1A\u62D2\u7EDD\u5E76\u7ED9\u51FA\u62E6\u622A\u8005\uFF0Cforce=true \u53EF\u5F3A\u5236\u70B9\u3002",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "\u8282\u70B9\u540D\uFF08\u5305\u542B\u5339\u914D\uFF09\u3002\u4E0E path \u4E8C\u9009\u4E00" },
            path: { type: "string", description: "\u8282\u70B9\u8DEF\u5F84\uFF08node_find \u8FD4\u56DE\u7684 path\uFF09" },
            index: { type: "number", description: "\u591A\u4E2A\u5339\u914D\u65F6\u7684\u5E8F\u53F7\uFF080 \u8D77\uFF09\uFF0C\u9ED8\u8BA4 0" },
            force: { type: "boolean", description: "responsible=false \u65F6\u4ECD\u5F3A\u5236\u70B9\u51FB\uFF0C\u9ED8\u8BA4 false" },
            holdMs: { type: "number", description: "\u6309\u4F4F\u65F6\u957F\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 80" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            x: { type: "number" },
            y: { type: "number" },
            node: { type: ["object", "null"], additionalProperties: true }
          },
          required: ["ok"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          if (!args.name && !args.path) throw new Error("\u9700\u8981 name \u6216 path \u53C2\u6570");
          const meta = await nodes.fetchTree(d);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || ""));
          const flat = nodes.flatten(meta.tree);
          const filter = { limit: 50 };
          if (args.path) {
            const exact = flat.filter((n) => n.path === args.path || n.path.replace(/#\d+$/, "") === args.path.replace(/#\d+$/, ""));
            if (!exact.length) throw new Error("\u672A\u627E\u5230 path=" + args.path + " \u7684\u8282\u70B9\uFF1B\u53EF\u5148 wxgame_node_find \u67E5\u770B\u5F53\u524D\u6811");
            if (exact.length > 1 && args.index == null) throw new Error("path \u5339\u914D\u5230 " + exact.length + " \u4E2A\u8282\u70B9\uFF0C\u4F20 index \u6307\u5B9A\u4E00\u4E2A");
            const node = exact[args.index || 0];
            return tapNode(d, node, args, flat);
          }
          const res = nodes.findNodes(flat, { ...filter, name: args.name });
          if (!res.count) throw new Error("\u672A\u627E\u5230 name \u5305\u542B\u300C" + args.name + "\u300D\u7684\u8282\u70B9\uFF1B\u7528 wxgame_node_tree \u6216 node_find \u67E5\u770B\u5F53\u524D\u8282\u70B9");
          if (res.count > 1 && args.index == null) {
            throw new Error("name \u5339\u914D\u5230 " + res.count + " \u4E2A\u8282\u70B9\uFF1A" + res.matches.slice(0, 5).map((m) => m.path).join(" | ") + "\uFF1B\u4F20 index \u6307\u5B9A\u4E00\u4E2A");
          }
          return tapNode(d, res.matches[args.index || 0], args, flat);
        }
      },
      {
        name: "wxgame_node_hittest",
        description: "\u547D\u4E2D\u9884\u5224\uFF1A\u7ED9\u5B9A\u6E38\u620F\u5750\u6807\uFF0C\u6309\u8282\u70B9\u6811\u63A8\u65AD\u5B9E\u9645\u63A5\u6536\u4E8B\u4EF6\u7684\u8282\u70B9\uFF08\u53EF\u89C1 + \u53EF\u89E6\u8FBE + \u5305\u542B\u8BE5\u70B9\uFF0C\u53D6\u6700\u6DF1\u5C42\uFF09\u3002\u70B9\u51FB\u524D\u7528\u5B83\u9A8C\u8BC1\u300C\u70B9\u4E86\u4F1A\u4E0D\u4F1A\u751F\u6548\u300D\uFF0C\u8FD4\u56DE\u88AB\u6D6E\u5C42\u62E6\u622A\u7684 blocking \u8282\u70B9\u3002",
        inputSchema: {
          type: "object",
          properties: {
            x: { type: "number", description: "X \u5750\u6807\uFF08\u6E38\u620F\u5750\u6807\uFF09" },
            y: { type: "number", description: "Y \u5750\u6807\uFF08\u6E38\u620F\u5750\u6807\uFF09" }
          },
          required: ["x", "y"]
        },
        outputSchema: {
          type: "object",
          properties: {
            hit: { type: "boolean" },
            node: { type: ["object", "null"], additionalProperties: true },
            blocking: { type: "array", items: { type: "object", additionalProperties: true } }
          },
          required: ["hit"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const meta = await nodes.fetchTree(d);
          if (!meta.available) throw new Error("\u8282\u70B9\u6811\u4E0D\u53EF\u7528\uFF1A" + (meta.reason || ""));
          const flat = nodes.flatten(meta.tree);
          const out = { ...nodes.hitTest(flat, args.x, args.y), source: meta.source, engine: meta.engine };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_calibrate",
        description: "\u8BFB\u53D6/\u8BBE\u7F6E\u89E6\u63A7\u6620\u5C04\uFF08\u4EFF\u5C04 page = m\xB7game + t\uFF09\u3002action=get \u8BFB\u5F53\u524D\u6620\u5C04\u4E0E\u6821\u51C6\u72B6\u6001\uFF1Baction=probe \u7ACB\u5373\u91CD\u8DD1\u63A2\u9488\u81EA\u52A8\u6821\u51C6\uFF08\u91CD\u88C5\u63A2\u9488 + \u6D3E\u53D1 2~3 \u6B21\u89E6\u6478\uFF09\uFF1Baction=set \u7528\u5B9E\u6D4B\u6837\u672C\u624B\u52A8\u8BBE\u5B9A\u2014\u2014\u63A2\u9488\u5931\u6548\u6216\u7279\u6B8A\u5E03\u5C40\u65F6\uFF0C\u7528 wxgame_tap {game:false} \u6D3E\u53D1\u5DF2\u77E5\u9875\u9762\u5750\u6807\u3001\u914D\u5408\u5916\u90E8 CDP \u5B9E\u6D4B client \u5750\u6807\uFF0C\u628A (page, client) \u6837\u672C\u5BF9\u5582\u8FDB\u6765\uFF0C\u6216\u76F4\u63A5\u7ED9 m/t\uFF1Baction=reset \u6E05\u9664\u6620\u5C04\uFF08\u4E0B\u6B21\u89E6\u6478\u91CD\u65B0\u81EA\u52A8\u6821\u51C6\uFF09\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["get", "probe", "set", "reset"], description: "get | probe | set | reset\uFF0C\u9ED8\u8BA4 get" },
            samples: {
              type: "array",
              description: "set\uFF1A\u5B9E\u6D4B\u6837\u672C\u5BF9\uFF0C\u81F3\u5C11 2 \u7EC4\u4E14\u4E24\u8F74\u5750\u6807\u6709\u5DEE\u5F02\uFF0C\u5982 [{pageX:195,pageY:422,clientX:-690,clientY:355}, \u2026]",
              items: {
                type: "object",
                properties: {
                  pageX: { type: "number" },
                  pageY: { type: "number" },
                  clientX: { type: "number" },
                  clientY: { type: "number" }
                },
                required: ["pageX", "pageY", "clientX", "clientY"]
              }
            },
            m: {
              type: "object",
              description: "set\uFF1A\u76F4\u63A5\u7ED9\u4EFF\u5C04\u7F29\u653E\uFF08page = m\xB7game + t\uFF09\uFF0C\u5982 {x:0.94, y:0.94}",
              properties: { x: { type: "number" }, y: { type: "number" } }
            },
            t: {
              type: "object",
              description: "set\uFF1A\u76F4\u63A5\u7ED9\u4EFF\u5C04\u5E73\u79FB\uFF0C\u5982 {x:827, y:88}",
              properties: { x: { type: "number" }, y: { type: "number" } }
            }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            calibrated: { type: "boolean" }
          },
          required: ["calibrated"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "get";
          if (action === "get") {
            const L = await d.layout({ refresh: false });
            const out2 = {
              calibrated: !!(d._calibration && d._calibration.calibrated),
              transform: { m: { x: L.scaleX, y: L.scaleY }, t: { x: L.offsetX, y: L.offsetY } },
              calibration: d._calibration || null,
              canvas: `${L.gameW}x${L.gameH}`,
              dpr: L.dpr
            };
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          if (action === "probe") {
            const out2 = await d.calibrate({ mode: "probe" });
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          if (action === "reset") {
            const out2 = d.resetCalibration();
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          if (args.m && args.t && isFinite(args.m.x) && isFinite(args.m.y) && isFinite(args.t.x) && isFinite(args.t.y)) {
            const out2 = d.setTransform({ mx: args.m.x, my: args.m.y, tx: args.t.x, ty: args.t.y }, { source: "manual", note: "\u76F4\u63A5\u7ED9\u5B9A\u7684\u4EFF\u5C04\u53C2\u6570" });
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          const samples = Array.isArray(args.samples) ? args.samples : [];
          if (samples.length < 2) throw new Error("set \u9700\u8981\u81F3\u5C11 2 \u7EC4\u6837\u672C\uFF08\u6216\u76F4\u63A5\u4F20 m/t\uFF09\uFF1B\u6837\u672C\u683C\u5F0F {pageX,pageY,clientX,clientY}");
          const pairs = samples.map((s) => ({ page: { x: s.pageX, y: s.pageY }, client: { x: s.clientX, y: s.clientY } }));
          const fit = fitAffine(pairs[0], pairs[1]) || (pairs[2] ? fitAffine(pairs[0], pairs[2]) : null);
          if (!fit) throw new Error("\u6837\u672C\u65E0\u6CD5\u62DF\u5408\u4EFF\u5C04\uFF08\u4E24\u7EC4\u6837\u672C\u7684 clientX/clientY \u5DEE\u5F02\u8FC7\u5C0F\uFF0C\u8BF7\u5728\u9875\u9762\u4E0D\u540C\u533A\u57DF\u91C7\u6837\uFF09");
          const out = d.setTransform(fit, {
            source: "manual",
            samples: pairs,
            note: "\u7531\u5916\u90E8\u5B9E\u6D4B\u6837\u672C\u62DF\u5408\uFF08page = m\xB7game + t\uFF09"
          });
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_record",
        description: "\u672C\u5730\u5F55\u5236\u56DE\u653E\uFF1Astart \u540E\u5728\u6A21\u62DF\u5668\u91CC\u4EBA\u5DE5\u64CD\u4F5C\uFF0C\u89E6\u6478\u5E8F\u5217\u88AB\u5F55\u4E0B\uFF1Bstop \u5BFC\u51FA\u4E3A replay \u6587\u4EF6\uFF08\u8BB0\u5F55\u5750\u6807\u5373\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u7528 wxgame_replay \u56DE\u653E\u3002\u9002\u5408\u300C\u7B56\u5212/\u6D4B\u8BD5\u81EA\u5DF1\u73A9\u4E00\u904D\u5173\u952E\u8DEF\u5F84\uFF0CAI \u8D1F\u8D23\u56DE\u653E\u4E0E\u65AD\u8A00\u300D\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["start", "status", "stop"], description: "start \u5F00\u59CB\u5F55\u5236 | status \u67E5\u770B\u8FDB\u5EA6 | stop \u5BFC\u51FA\uFF0C\u9ED8\u8BA4 status" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            recording: { type: "boolean" }
          },
          required: ["ok"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "status";
          if (action === "start") {
            const out2 = await record.start(d);
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          if (action === "stop") {
            const out2 = await record.stop(d);
            return { content: [jsonText(out2)], structuredContent: out2 };
          }
          const out = await record.statusRecord(d);
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_export_minigametest",
        description: "\u628A wxgame_run \u7684 steps \u751F\u6210\u5B98\u65B9 MiniGameTest \u6846\u67B6\u7684 test.js\uFF08\u672C\u5730\u8DD1\u8FC7\u7684\u6D41\u7A0B\u539F\u6837\u642C\u5230\u4E91\u6D4B\u771F\u673A\uFF09\u3002tap/drag/sleep/\u8282\u70B9\u6B65\u9AA4\u5B8C\u6574\u6620\u5C04\uFF1B\u8868\u8FBE\u5F0F\u7C7B\u6B65\u9AA4\uFF08assert/waitFor/eval\uFF09\u5BFC\u51FA\u4E3A TODO \u6CE8\u91CA\u63D0\u793A\u4EBA\u5DE5\u6539\u5199\uFF0C\u8FD4\u56DE unmapped \u6E05\u5355\u3002\u4E0D\u9700\u8981\u8FDE\u63A5\u6E38\u620F\uFF0C\u79BB\u7EBF\u53EF\u7528\u3002",
        inputSchema: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              description: "\u4E0E wxgame_run \u76F8\u540C\u7684\u6B65\u9AA4 DSL",
              items: { type: "object", additionalProperties: true }
            },
            title: { type: "string", description: "\u7528\u4F8B\u6807\u9898\uFF08\u5199\u8FDB\u751F\u6210\u6587\u4EF6\u5934\u6CE8\u91CA\uFF09" },
            save: { type: "string", description: "\u843D\u76D8\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts \u76EE\u5F55 exports/\uFF0C\u4E0D\u80FD\u542B ..\uFF09" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            file: { type: ["string", "null"] },
            steps: { type: "number" },
            mapped: { type: "number" },
            unmapped: { type: "array", items: { type: "object", additionalProperties: true } }
          },
          required: ["steps"],
          additionalProperties: true
        },
        handler: async (args) => {
          if (!Array.isArray(args.steps) || !args.steps.length) throw new Error("steps \u4E0D\u80FD\u4E3A\u7A7A");
          const { code, unmapped, steps, mapped } = exportMinigametest(args.steps, { title: args.title || "exported case" });
          let file = null;
          try {
            const d = await ensureDriver();
            const name = args.save ? safeWritePath(path.join("exports", args.save), d.artifactsDir) : null;
            const r = saveExport(d, code, { unmapped, steps, mapped }, args.save);
            file = r.file;
          } catch (e) {
          }
          const out = { steps, mapped, unmapped, file, codePreview: code.slice(0, 600), fullCode: file ? void 0 : code };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_screenshot",
        description: "\u622A\u53D6\u5F53\u524D\u6E38\u620F\u753B\u9762\u3002inline=true \u65F6\u8FD4\u56DE\u56FE\u7247\u4F9B\u6A21\u578B\u67E5\u770B\uFF08\u9ED8\u8BA4\u7F29\u653E\u5230 0.5 \u7701 token\uFF0C\u7EC6\u8282\u7528 clip \u88C1\u526A\uFF09\uFF1B\u53EA\u4F20 save \u65F6\u4EC5\u843D\u76D8\u8FD4\u56DE\u8DEF\u5F84\uFF0C\u9002\u5408\u7559\u8BC1\u636E\u3002",
        inputSchema: {
          type: "object",
          properties: {
            inline: { type: "boolean", description: "\u662F\u5426\u5185\u8054\u8FD4\u56DE\u56FE\u7247\u6570\u636E\uFF1B\u9ED8\u8BA4\uFF1A\u4E0D\u4F20 save \u65F6 true\uFF0C\u4F20\u4E86 save \u65F6 false" },
            scale: { type: "number", description: "\u5185\u8054\u56FE\u7247\u7F29\u653E\u6BD4\u4F8B 0~1\uFF0C\u9ED8\u8BA4 0.5\uFF1B\u843D\u76D8\u6587\u4EF6\u59CB\u7EC8\u4E3A\u539F\u59CB\u5206\u8FA8\u7387" },
            save: { type: "string", description: "\u4FDD\u5B58\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts \u76EE\u5F55\uFF0C\u4E0D\u80FD\u542B ..\uFF0C\u622A\u56FE\u7EDF\u4E00\u653E shots/ \u4E0B\uFF09" },
            clip: {
              type: "object",
              description: "\u53EF\u9009\u88C1\u526A\u533A\u57DF\uFF0C\u6E38\u620F\u5750\u6807",
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" }
              }
            }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const inline = args.inline === void 0 ? !args.save : args.inline !== false;
          const wantSave = !!args.save;
          const inlineScale = args.scale === void 0 ? args.clip ? 1 : 0.5 : args.scale;
          let saved = null;
          if (wantSave) saved = d.saveArtifact(args.save, await d.screenshot({ clip: args.clip }));
          let buf = null;
          if (inline) {
            buf = wantSave && inlineScale === 1 && !args.clip ? fs.readFileSync(saved) : await d.screenshot({ clip: args.clip, scale: inlineScale });
          }
          const layout = await d.layout();
          const meta = { file: saved, dpr: layout.dpr, inline: !!buf };
          if (buf) {
            const png = decode(buf);
            meta.width = png.width;
            meta.height = png.height;
            meta.scale = inlineScale;
          }
          const content = [jsonText(meta)];
          if (buf) content.push({ type: "image", data: buf.toString("base64"), mimeType: "image/png" });
          return { content };
        }
      },
      {
        name: "wxgame_find_image",
        description: "\u6A21\u677F\u627E\u56FE\uFF08NCC \u5F52\u4E00\u5316\u4E92\u76F8\u5173\uFF09\u3002\u4F20 template \u6587\u4EF6\u8DEF\u5F84\u5728\u6574\u5C4F\u4E2D\u67E5\u627E\uFF1B\u6216\u4F20 clip \u533A\u57DF\u5148\u622A\u56FE\u4F5C\u4E3A\u6A21\u677F\u518D\u67E5\u627E\uFF08\u7528\u4E8E\u9A8C\u8BC1\u533A\u57DF\u53EF\u5B9A\u4F4D\uFF09\u3002\u8FD4\u56DE\u6E38\u620F\u5750\u6807\u3001\u5339\u914D\u5F97\u5206\u4E0E\u4E2D\u5FC3\u70B9\u3002",
        inputSchema: {
          type: "object",
          properties: {
            template: { type: "string", description: "\u6A21\u677F PNG \u6587\u4EF6\u8DEF\u5F84" },
            clip: {
              type: "object",
              description: "\u6A21\u677F\u533A\u57DF\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u4E0E template \u4E8C\u9009\u4E00",
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" }
              }
            },
            threshold: { type: "number", description: "\u5339\u914D\u9608\u503C\uFF0C\u9ED8\u8BA4 0.9" },
            scales: {
              type: "array",
              items: { type: "number" },
              description: "\u591A\u5C3A\u5EA6\u6A21\u677F\u6BD4\u4F8B\uFF0C\u5982 [1,0.8,1.2]\uFF0C\u9ED8\u8BA4 [1]\uFF1B\u7528\u4E8E\u9002\u914D\u4E0D\u540C\u5206\u8FA8\u7387/\u7F29\u653E"
            },
            saveTemplate: { type: "string", description: "clip \u6A21\u5F0F\u4E0B\u4FDD\u5B58\u6A21\u677F\u7684\u6587\u4EF6\u540D" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          let tpl;
          let clipRegion = null;
          if (args.template) {
            tpl = fs.readFileSync(resolvePath(args.template));
          } else if (args.clip) {
            clipRegion = args.clip;
            tpl = await d.captureTemplate(clipRegion, args.saveTemplate);
          } else {
            throw new Error("\u9700\u8981\u63D0\u4F9B template \u6216 clip");
          }
          const screen = await d.screenshot();
          const found = await d.findImage(tpl, { screen, threshold: args.threshold, scales: args.scales });
          return {
            content: [
              jsonText({
                ...found,
                threshold: args.threshold === void 0 ? 0.9 : args.threshold,
                templateSource: args.template ? resolvePath(args.template) : "clip",
                clip: clipRegion
              })
            ]
          };
        }
      },
      {
        name: "wxgame_stitch",
        description: "\u957F\u622A\u56FE\u62FC\u63A5\uFF1A\u628A\u591A\u5F20\u5206\u6BB5 PNG \u62FC\u6210\u4E00\u5F20\u957F\u56FE\uFF08\u7EB5\u5411\u6216\u6A2A\u5411\uFF09\u3002\u9002\u5408\u6EDA\u52A8/\u957F\u5173\u5361\u5185\u5BB9\u53D6\u8BC1\uFF1A\u7528 wxgame_run \u7684 drag + screenshot \u6B65\u9AA4\u5206\u6BB5\u622A\u56FE\u540E\u62FC\u63A5\u3002\u8FD4\u56DE\u62FC\u63A5\u7ED3\u679C\u5C3A\u5BF8\u4E0E\u6587\u4EF6\u8DEF\u5F84\uFF0C\u53EA\u56DE\u8DEF\u5F84\u4E0D\u5185\u8054\u3002",
        inputSchema: {
          type: "object",
          properties: {
            files: {
              type: "array",
              items: { type: "string" },
              description: "\u5206\u6BB5\u622A\u56FE\u8DEF\u5F84\uFF08\u76F8\u5BF9\u4EA7\u7269\u76EE\u5F55\u6216\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u6309\u62FC\u63A5\u987A\u5E8F\u6392\u5217\uFF09\uFF0C\u81F3\u5C11 2 \u5F20"
            },
            out: { type: "string", description: "\u8F93\u51FA\u6587\u4EF6\u540D\uFF0C\u9ED8\u8BA4 shots/long-<\u65F6\u95F4\u6233>.png\uFF08\u76F8\u5BF9\u4EA7\u7269\u76EE\u5F55\uFF09" },
            direction: { type: "string", enum: ["vertical", "horizontal"], description: "\u62FC\u63A5\u65B9\u5411\uFF0C\u9ED8\u8BA4 vertical" },
            overlap: { type: "number", description: "\u76F8\u90BB\u4E24\u6BB5\u7684\u91CD\u53E0\u50CF\u7D20\uFF0C\u62FC\u63A5\u65F6\u88C1\u6389\u540E\u4E00\u6BB5\u5F00\u5934\u5BF9\u5E94\u884C/\u5217\uFF0C\u9ED8\u8BA4 0" }
          },
          required: ["files"]
        },
        outputSchema: {
          type: "object",
          properties: {
            file: { type: "string" },
            width: { type: "number" },
            height: { type: "number" },
            segments: { type: "number" },
            overlap: { type: "number" }
          },
          required: ["file"],
          additionalProperties: true
        },
        handler: async (args) => {
          const files = args.files || [];
          if (!Array.isArray(files) || files.length < 2) throw new Error("files \u81F3\u5C11 2 \u5F20\u5206\u6BB5\u622A\u56FE");
          const d = await ensureDriver();
          const bufs = files.map((f) => fs.readFileSync(resolvePath(f)));
          const out = stitchPngs(bufs, { direction: args.direction, overlap: args.overlap });
          const saved = d.saveArtifact(args.out || `shots/long-${stamp()}.png`, out);
          const meta = decode(out);
          const res = { file: saved, width: meta.width, height: meta.height, segments: files.length, overlap: Number(args.overlap) || 0 };
          return { content: [jsonText(res)], structuredContent: res };
        }
      },
      {
        name: "wxgame_tap",
        description: "\u70B9\u51FB\u6307\u5B9A\u5750\u6807\u3002game=true\uFF08\u9ED8\u8BA4\uFF09\u65F6\u6309\u6E38\u620F\u5750\u6807\uFF0C\u81EA\u52A8\u52A0\u89E6\u63A7\u504F\u79FB\uFF1Bgame=false \u65F6\u6309\u9875\u9762 CSS \u5750\u6807\u3002",
        inputSchema: {
          type: "object",
          properties: {
            x: { type: "number", description: "X \u5750\u6807" },
            y: { type: "number", description: "Y \u5750\u6807" },
            game: { type: "boolean", description: "\u662F\u5426\u4F7F\u7528\u6E38\u620F\u5750\u6807\uFF0C\u9ED8\u8BA4 true" },
            holdMs: { type: "number", description: "\u6309\u4F4F\u65F6\u957F\uFF08\u6BEB\u79D2\uFF09\uFF0C\u9ED8\u8BA4 80" }
          },
          required: ["x", "y"]
        },
        outputSchema: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            x: { type: "number" },
            y: { type: "number" },
            coordinate: { type: "string", enum: ["game", "page"] }
          },
          required: ["ok"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const opts = { holdMs: args.holdMs };
          if (args.game === false) await d.tap(args.x, args.y, opts);
          else await d.tapGame(args.x, args.y, opts);
          const out = { ok: true, x: args.x, y: args.y, coordinate: args.game === false ? "page" : "game" };
          return { content: [jsonText(out)], structuredContent: out };
        }
      },
      {
        name: "wxgame_drag",
        description: "\u4ECE\u4E00\u70B9\u62D6\u62FD\u5230\u53E6\u4E00\u70B9\uFF08\u9ED8\u8BA4\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u7528\u4E8E\u6447\u6746/\u6ED1\u52A8\u7C7B\u64CD\u4F5C\u3002",
        inputSchema: {
          type: "object",
          properties: {
            fromX: { type: "number" },
            fromY: { type: "number" },
            toX: { type: "number" },
            toY: { type: "number" },
            game: { type: "boolean", description: "\u662F\u5426\u4F7F\u7528\u6E38\u620F\u5750\u6807\uFF0C\u9ED8\u8BA4 true" },
            steps: { type: "number", description: "\u62D6\u52A8\u5206\u6B65\u6570\uFF0C\u9ED8\u8BA4 6" },
            stepMs: { type: "number", description: "\u6BCF\u6B65\u95F4\u9694\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 16" }
          },
          required: ["fromX", "fromY", "toX", "toY"]
        },
        outputSchema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const opts = { steps: args.steps, stepMs: args.stepMs };
          if (args.game === false) {
            await d.drag({ x: args.fromX, y: args.fromY }, { x: args.toX, y: args.toY }, opts);
          } else {
            await d.dragGame({ x: args.fromX, y: args.fromY }, { x: args.toX, y: args.toY }, opts);
          }
          return { content: [jsonText({ ok: true })], structuredContent: { ok: true } };
        }
      },
      {
        name: "wxgame_state",
        description: "\u8BFB\u53D6\u6E38\u620F\u72B6\u6001\u3002\u4E0D\u4F20 expr \u65F6\u8FD4\u56DE\u901A\u7528\u72B6\u6001\uFF08GameGlobal.databus\u3001__main.player\u3001\u89E6\u6478\u63A2\u9488\uFF09\uFF1B\u4F20 expr \u65F6\u6267\u884C\u81EA\u5B9A\u4E49\u8868\u8FBE\u5F0F\u5E76\u8FD4\u56DE\u7ED3\u679C\u3002",
        inputSchema: {
          type: "object",
          properties: {
            expr: { type: "string", description: "\u81EA\u5B9A\u4E49 JS \u8868\u8FBE\u5F0F\uFF0C\u8FD4\u56DE JSON \u5B57\u7B26\u4E32\u6216\u666E\u901A\u503C" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const state = await d.state(args.expr);
          return { content: [jsonText(state)] };
        }
      },
      {
        name: "wxgame_eval",
        description: "\u5728\u6E38\u620F\u4E0A\u4E0B\u6587\u6267\u884C\u4EFB\u610F JS \u8868\u8FBE\u5F0F\u5E76\u8FD4\u56DE\u7ED3\u679C\uFF08\u7528\u4E8E\u8BFB\u53D6\u81EA\u5B9A\u4E49\u5168\u5C40\u53D8\u91CF\u3001\u89E6\u53D1\u5185\u90E8\u65B9\u6CD5\uFF09\u3002",
        inputSchema: {
          type: "object",
          properties: { expr: { type: "string", description: "\u8981\u6267\u884C\u7684 JS \u8868\u8FBE\u5F0F" } },
          required: ["expr"]
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const value = await d.eval(args.expr);
          let parsed = value;
          if (typeof value === "string") {
            try {
              parsed = JSON.parse(value);
            } catch (e) {
              parsed = value;
            }
          }
          return { content: [jsonText({ result: parsed })] };
        }
      },
      {
        name: "wxgame_wait_for",
        description: "\u8F6E\u8BE2\u7B49\u5F85\u8868\u8FBE\u5F0F\u8FD4\u56DE true\uFF0C\u7528\u4E8E\u65AD\u8A00\u754C\u9762\u5207\u6362/\u52A0\u8F7D\u5B8C\u6210\u3002\u8D85\u65F6\u8FD4\u56DE\u9519\u8BEF\u3002",
        inputSchema: {
          type: "object",
          properties: {
            expr: { type: "string", description: "\u8FD4\u56DE\u5E03\u5C14\u503C\u7684 JS \u8868\u8FBE\u5F0F" },
            timeoutMs: { type: "number", description: "\u8D85\u65F6\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 5000" },
            intervalMs: { type: "number", description: "\u8F6E\u8BE2\u95F4\u9694\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 100" }
          },
          required: ["expr"]
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const t0 = Date.now();
          await d.waitForExpr(args.expr, { timeout: args.timeoutMs ?? 5e3, interval: args.intervalMs ?? 100 });
          return { content: [jsonText({ ok: true, waitedMs: Date.now() - t0, expr: args.expr })] };
        }
      },
      {
        name: "wxgame_assert",
        description: "\u7ACB\u5373\u65AD\u8A00\u8868\u8FBE\u5F0F\u8FD4\u56DE true\uFF0C\u5426\u5219\u8FD4\u56DE\u9519\u8BEF\u4E0E\u5F53\u524D\u901A\u7528\u72B6\u6001\uFF0C\u4FBF\u4E8E\u5B9A\u4F4D\u95EE\u9898\u3002",
        inputSchema: {
          type: "object",
          properties: {
            expr: { type: "string", description: "\u8FD4\u56DE\u5E03\u5C14\u503C\u7684 JS \u8868\u8FBE\u5F0F" },
            message: { type: "string", description: "\u65AD\u8A00\u8BF4\u660E" }
          },
          required: ["expr"]
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const ok = await d.eval(args.expr);
          if (ok !== true) {
            const state = await d.state().catch(() => null);
            return {
              isError: true,
              content: [jsonText({ ok: false, message: args.message || args.expr, state })]
            };
          }
          return { content: [jsonText({ ok: true })] };
        }
      },
      {
        name: "wxgame_install_probe",
        description: "\u91CD\u65B0\u6CE8\u5165\u89E6\u6478\u63A2\u9488\uFF08GameGlobal.__autoTestProbe\uFF09\uFF0C\u7528\u4E8E\u786E\u8BA4\u89E6\u6478\u4E8B\u4EF6\u662F\u5426\u771F\u7684\u88AB\u6E38\u620F\u6536\u5230\u3002",
        inputSchema: { type: "object", properties: {} },
        handler: async () => {
          const d = await ensureDriver();
          const probe = await d.installProbe();
          return { content: [jsonText(probe)] };
        }
      },
      {
        name: "wxgame_autoplay",
        description: "\u81EA\u52A8\u6E38\u73A9\u5E76\u68C0\u6D4B\u5F02\u5E38\uFF08JS \u5F02\u5E38\u3001console error\u3001\u5E27/\u753B\u9762\u51BB\u7ED3\u3001\u9ED1\u767D\u5C4F\u3001\u5206\u6570\u56DE\u9000\u7B49\uFF09\u3002\u8BC1\u636E\u5199\u5165 artifacts\uFF0C\u8FD4\u56DE\u6458\u8981\u3002",
        inputSchema: {
          type: "object",
          properties: {
            ...GAMEPLAY_PARAMS,
            seconds: { type: "number", description: "\u6E38\u73A9\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 30" },
            maxGames: { type: "number", description: "\u6700\u591A\u5C40\u6570\uFF0C0 \u8868\u793A\u53EA\u6309\u65F6\u957F\uFF0C\u9ED8\u8BA4 0" },
            intervalMs: { type: "number", description: "\u64CD\u4F5C\u95F4\u9694\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 220" },
            strictWarnings: { type: "boolean", description: "\u662F\u5426\u628A console.warn \u544A\u8B66\u4E5F\u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false" },
            summaryOnly: { type: "boolean", description: "\u53EA\u8FD4\u56DE\u6458\u8981\uFF08\u5B8C\u6574\u7ED3\u679C\u843D\u76D8\uFF0C\u8DEF\u5F84\u89C1 detailFile\uFF09\uFF0C\u9ED8\u8BA4 true" },
            ...SCREENCAST_PARAMS
          }
        },
        outputSchema: SCHEMA_RUN,
        handler: async (args) => {
          const d = await ensureDriver();
          rememberGameplay(args);
          const r = await getResolver(d);
          tracer = new Tracer(d, { captureCdp: true });
          if (!coverage || !coverage.running) {
            coverage = new CoverageCollector(d.cdp, { resolver: r });
            await coverage.start().catch(() => null);
          }
          await tracer.start().catch(() => null);
          const perf = new PerfSampler(d);
          await perf.start().catch(() => null);
          let summary;
          try {
            summary = await screencast.wrap(
              d,
              args,
              () => runAutoplay(d, {
                seconds: args.seconds,
                maxGames: args.maxGames,
                intervalMs: args.intervalMs,
                ...pickGameplay(args),
                tracer,
                resolver: r,
                perf,
                invariants: getInvariants().list().length ? getInvariants() : null,
                strictWarnings: args.strictWarnings === true,
                onLog: (line) => process.stderr.write(line + "\n")
              })
            );
            if (getInvariants().list().length) summary.invariants = getInvariants().list();
          } finally {
            const cap = await coverage.stop().catch(() => null);
            if (summary) {
              try {
                summary.coverage = cap ? await coverage.summarize(cap) : null;
              } catch (e) {
                summary.coverage = null;
              }
            }
          }
          if (!summary) summary = { mode: "autoplay", anomalies: [], anomalyCount: 0 };
          lastPerf = summary.performance || null;
          lastRun = {
            run: summary,
            anomalies: summary.anomalies || [],
            trace: summary.trace || [],
            coverage: summary.coverage || null,
            perf: lastPerf
          };
          const out = await trimRun(args, summary, "autoplay", { screencast: summary.screencast });
          return { content: [jsonText(out), ...screencastImages(summary, inlineKeyframeCount(args, summary))], structuredContent: out };
        }
      },
      {
        name: "wxgame_trace",
        description: "\u8FD0\u884C\u65F6\u5F02\u5E38\u8FFD\u8E2A\u3002\u6CE8\u5165 wx.onError / onUnhandledRejection / onMemoryWarning / \u7F51\u7EDC\u8BF7\u6C42\u94A9\u5B50\uFF0C\u5E76\u53EF\u9009\u76D1\u542C CDP \u672A\u6355\u83B7\u5F02\u5E38\u4E0E console error\uFF0C\u6309\u6307\u7EB9\u53BB\u91CD\u3002action: start \u5F00\u59CB\u3001sync \u62C9\u53D6\u65B0\u589E\u3001stop \u505C\u6B62\u5E76\u8FD4\u56DE\u5168\u90E8\u3001get \u8BFB\u53D6\u5168\u90E8\u3001reset \u6E05\u7A7A\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["start", "sync", "stop", "get", "reset"],
              description: "start | sync | stop | get | reset\uFF0C\u9ED8\u8BA4 sync"
            },
            captureCdp: { type: "boolean", description: "start \u65F6\u662F\u5426\u540C\u65F6\u76D1\u542C CDP \u5F02\u5E38/console error\uFF0C\u9ED8\u8BA4 true" },
            limit: { type: "number", description: "get \u65F6\u6700\u591A\u8FD4\u56DE\u6761\u6570\uFF0C\u9ED8\u8BA4 20" },
            offset: { type: "number", description: "get \u65F6\u8DF3\u8FC7\u7684\u6761\u6570\uFF0C\u9ED8\u8BA4 0" }
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            events: { type: "array", items: { type: "object", additionalProperties: true } },
            stats: SCHEMA_OBJ,
            total: { type: "number" },
            hasMore: { type: "boolean" },
            nextOffset: { type: ["number", "null"] }
          },
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "sync";
          if (action === "start") {
            if (tracer) await tracer.stop().catch(() => null);
            tracer = new Tracer(d, { captureCdp: args.captureCdp !== false });
            const started = await tracer.start();
            return { content: [jsonText({ ...started, target: d.cdp.target.url })] };
          }
          if (!tracer) {
            if (action === "get" || action === "stop") {
              return { content: [jsonText({ events: [], stats: null, note: "\u672A\u542F\u52A8\u8FFD\u8E2A" })] };
            }
            tracer = new Tracer(d, { captureCdp: args.captureCdp !== false });
            await tracer.start();
          }
          if (action === "reset") {
            await tracer.reset();
            return { content: [jsonText({ ok: true, reset: true })] };
          }
          if (action === "sync") {
            const fresh = await tracer.sync();
            return { content: [jsonText({ events: fresh, stats: tracer.stats() })] };
          }
          let events;
          if (action === "stop") {
            const stopped = await tracer.stop();
            events = stopped.events;
          } else {
            events = tracer.all();
          }
          const r = await getResolver(d);
          const resolved = await r.resolveAnomalies(events).catch(() => events);
          if (action === "stop" && lastRun && resolved.length) {
            const keyOf = (e) => [e.kind, e.message, e.codeLocation && e.codeLocation.file, e.codeLocation && e.codeLocation.line].join("|");
            const existing = new Set(lastRun.anomalies.map(keyOf));
            for (const ev of resolved) {
              if (existing.has(keyOf(ev))) continue;
              existing.add(keyOf(ev));
              lastRun.anomalies.push(ev);
            }
            lastRun.trace = (lastRun.trace || []).concat(resolved);
            if (lastRun.run) {
              lastRun.run.anomalyCount = lastRun.anomalies.length;
              lastRun.run.anomalyKinds = [...new Set(lastRun.anomalies.map((a) => a.kind))];
            }
          }
          const paginated = action === "get" || args.limit != null || args.offset != null;
          let out = { events: resolved, stats: tracer.stats() };
          if (paginated) {
            const total = resolved.length;
            const offset = Math.max(0, Number(args.offset) || 0);
            const limit = args.limit == null ? 20 : Math.max(0, Number(args.limit));
            const page = resolved.slice(offset, offset + limit);
            out = {
              events: page,
              stats: tracer.stats(),
              total,
              offset,
              limit,
              hasMore: offset + page.length < total,
              nextOffset: offset + page.length < total ? offset + page.length : null
            };
          }
          return { content: [jsonText(out)] };
        }
      },
      {
        name: "wxgame_coverage",
        description: "JS \u8986\u76D6\u7387\u91C7\u96C6\uFF08CDP Profiler precise coverage\uFF09\u3002action: start \u5F00\u59CB\u3001stop \u505C\u6B62\u5E76\u8FD4\u56DE\u6C47\u603B\u3001get \u8BFB\u53D6\u4E0A\u6B21\u6C47\u603B\u3002\u6C47\u603B\u542B\u6309\u539F\u59CB\u6587\u4EF6\u805A\u5408\u7684\u51FD\u6570/\u884C\u8986\u76D6\u7387\u3001\u672A\u8986\u76D6\u51FD\u6570\u4E0E\u5EFA\u8BAE\u8865\u6D4B\u70B9\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["start", "stop", "get"], description: "start | stop | get\uFF0C\u9ED8\u8BA4 get" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "get";
          if (action === "start") {
            const r = await getResolver(d);
            coverage = new CoverageCollector(d.cdp, { resolver: r });
            const started = await coverage.start();
            return { content: [jsonText({ ...started, target: d.cdp.target.url })] };
          }
          if (!coverage) throw new Error('\u5C1A\u672A\u542F\u52A8\u8986\u76D6\u7387\u91C7\u96C6\uFF0C\u8BF7\u5148 wxgame_coverage {action:"start"}');
          if (action === "stop") {
            const cap = await coverage.stop();
            const summary = await coverage.summarize(cap);
            let rawFile = null;
            try {
              rawFile = d.saveArtifact(`coverage/coverage-${stamp()}.json`, Buffer.from(JSON.stringify(cap || {}, null, 2)));
            } catch (e) {
              rawFile = null;
            }
            return { content: [jsonText({ ...summary, rawFile })] };
          }
          return { content: [jsonText(coverage.lastSummary || { note: "\u5C1A\u65E0\u6C47\u603B\uFF0C\u8BF7\u5148 stop" })] };
        }
      },
      {
        name: "wxgame_explore",
        description: "\u63A2\u7D22\u5F0F\u81EA\u52A8\u6D4B\u8BD5\uFF1A\u72B6\u6001\u65B0\u9896\u5EA6 + \u8986\u76D6\u7387\u589E\u76CA\u9A71\u52A8\uFF0C\u672A\u63A2\u7D22\u533A\u57DF\u4F18\u5148\uFF0C\u52A8\u4F5C\u5E8F\u5217\u53EF\u56DE\u653E\u3002\u4F20 goal \u53EF\u505A\u76EE\u6807\u5BFC\u5411\u63A2\u7D22\uFF08\u6CBF\u5DF2\u77E5\u72B6\u6001\u56FE\u56DE\u5230\u8BBF\u95EE\u6700\u5C11\u7684\u72B6\u6001\u518D\u968F\u673A\u63A2\u7D22\uFF0C\u76F4\u5230 goal.expr \u4E3A true\uFF09\u3002\u4F20 seed \u53EF\u590D\u73B0\u52A8\u4F5C\u5E8F\u5217\uFF1B\u4F20 resume \u7EED\u8DD1\u5DF2\u843D\u76D8\u7684\u72B6\u6001\u56FE\u3002\u6BCF\u6B21\u8FD0\u884C\u90FD\u4F1A\u628A\u72B6\u6001\u56FE\u5199\u5230 traces/state-graph.json\u3002",
        inputSchema: {
          type: "object",
          properties: {
            ...GAMEPLAY_PARAMS,
            seconds: { type: "number", description: "\u63A2\u7D22\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 20" },
            maxActions: { type: "number", description: "\u6700\u591A\u52A8\u4F5C\u6570\uFF0C0 \u8868\u793A\u53EA\u6309\u65F6\u957F\uFF0C\u9ED8\u8BA4 0" },
            intervalMs: { type: "number", description: "\u52A8\u4F5C\u95F4\u9694\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 220" },
            seed: { type: "number", description: "\u968F\u673A\u79CD\u5B50\u3002\u76F8\u540C seed\u3001\u76F8\u540C maxActions \u4E0B\u52A8\u4F5C\u5E8F\u5217\u53EF\u590D\u73B0\uFF1B\u4E0D\u4F20\u5219\u6309\u5F53\u524D\u65F6\u95F4\u751F\u6210\uFF0C\u7ED3\u679C\u91CC\u8FD4\u56DE seed" },
            resume: { type: "boolean", description: "\u7EED\u8DD1\uFF1A\u52A0\u8F7D traces/state-graph.json \u91CC\u5DF2\u7D2F\u79EF\u7684\u72B6\u6001\u56FE\u7EE7\u7EED\u63A2\u7D22\uFF08\u7ED3\u675F\u65F6\u5408\u5E76\u5199\u56DE\uFF09\u3002\u5206\u8FA8\u7387\u4E0E\u4E0A\u6B21\u4E0D\u4E00\u81F4\u65F6\u653E\u5F03\u7EED\u8DD1\u5E76\u8FD4\u56DE graph_layout_mismatch\uFF0C\u9ED8\u8BA4 false" },
            coverageGuided: { type: "boolean", description: "\u662F\u5426\u7528\u8986\u76D6\u7387\u589E\u76CA\u4E0E\u7F51\u683C\u626B\u63CF\u9A71\u52A8\u63A2\u7D22\uFF0C\u9ED8\u8BA4 true" },
            goal: {
              type: "object",
              description: "\u76EE\u6807\u5BFC\u5411\u63A2\u7D22\uFF1A\u6309\u5DF2\u77E5\u72B6\u6001\u56FE\u91CD\u653E\u5230\u8BBF\u95EE\u6B21\u6570\u6700\u5C11\u7684\u72B6\u6001\u5E76\u5728\u90A3\u91CC\u968F\u673A\u63A2\u7D22\uFF0Cgoal.expr \u4E3A true \u65F6\u505C\u6B62",
              properties: {
                expr: { type: "string", description: '\u76EE\u6807\u8FBE\u6210\u8868\u8FBE\u5F0F\uFF08\u8FD4\u56DE\u5E03\u5C14\uFF09\uFF0C\u5982 "GameGlobal.myGame.level >= 5"' },
                maxHops: { type: "number", description: "\u5355\u6B21\u89C4\u5212\u6700\u591A\u91CD\u653E\u7684\u52A8\u4F5C\u6570\uFF0C\u9ED8\u8BA4 6" }
              },
              required: ["expr"]
            },
            strictWarnings: { type: "boolean", description: "\u662F\u5426\u628A console.warn \u544A\u8B66\u4E5F\u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false" },
            summaryOnly: { type: "boolean", description: "\u53EA\u8FD4\u56DE\u6458\u8981\uFF08\u5B8C\u6574\u7ED3\u679C\u843D\u76D8\uFF0C\u8DEF\u5F84\u89C1 detailFile\uFF09\uFF0C\u9ED8\u8BA4 true" },
            ...SCREENCAST_PARAMS
          }
        },
        outputSchema: SCHEMA_RUN,
        handler: async (args) => {
          const d = await ensureDriver();
          rememberGameplay(args);
          const r = await getResolver(d);
          tracer = new Tracer(d, { captureCdp: true });
          if (!coverage || !coverage.running) {
            coverage = new CoverageCollector(d.cdp, { resolver: r });
            await coverage.start().catch(() => null);
          }
          await tracer.start().catch(() => null);
          const perf = new PerfSampler(d);
          await perf.start().catch(() => null);
          let summary;
          try {
            summary = await screencast.wrap(
              d,
              args,
              () => runExplore(d, {
                seconds: args.seconds,
                maxActions: args.maxActions,
                intervalMs: args.intervalMs,
                coverageGuided: args.coverageGuided,
                seed: args.seed,
                resume: args.resume === true,
                ...pickGameplay(args),
                goal: args.goal,
                tracer,
                resolver: r,
                coverage,
                perf,
                invariants: getInvariants().list().length ? getInvariants() : null,
                strictWarnings: args.strictWarnings === true,
                onLog: (line) => process.stderr.write(line + "\n")
              })
            );
            if (getInvariants().list().length) summary.invariants = getInvariants().list();
          } finally {
            const cap = await coverage.stop().catch(() => null);
            if (summary) {
              try {
                summary.coverage = cap ? await coverage.summarize(cap) : null;
              } catch (e) {
                summary.coverage = null;
              }
            }
          }
          if (!summary) summary = { mode: "explore", anomalies: [], anomalyCount: 0 };
          lastPerf = summary.performance || null;
          lastRun = {
            run: summary,
            anomalies: summary.anomalies || [],
            trace: summary.trace || [],
            coverage: summary.coverage || null,
            perf: lastPerf
          };
          const out = await trimRun(args, summary, "explore", { screencast: summary.screencast });
          return { content: [jsonText(out), ...screencastImages(summary, inlineKeyframeCount(args, summary))], structuredContent: out };
        }
      },
      {
        name: "wxgame_state_graph",
        description: "\u63A2\u7D22\u72B6\u6001\u56FE\uFF1Awxgame_explore \u6BCF\u6B21\u8FD0\u884C\u90FD\u4F1A\u628A\u72B6\u6001\u8F6C\u79FB\u56FE\u7D2F\u79EF\u5230 traces/state-graph.json\u3002save \u4FDD\u5B58\uFF08\u53EF\u5148\u7528 run \u6307\u5B9A\u7684\u79D2\u6570\u8DD1\u4E00\u8F6E\u63A2\u7D22\uFF09\uFF0Canalyze \u627E\u51FA\u6B7B\u72B6\u6001\u3001\u5C11\u8D70\u7684\u72B6\u6001\u3001\u73AF\u548C\u9AD8\u9891\u8F6C\u79FB\uFF0Ccases \u4ECE\u56FE\u91CC\u751F\u6210\u5230\u8FBE\u5C11\u89C1\u72B6\u6001\u7684\u53EF\u56DE\u653E\u7528\u4F8B\uFF08actions \u53EF\u4EA4\u7ED9 wxgame_replay\uFF09\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["save", "analyze", "cases"], description: "save | analyze | cases\uFF0C\u9ED8\u8BA4 analyze" },
            file: { type: "string", description: "\u72B6\u6001\u56FE\u6587\u4EF6\uFF08\u76F8\u5BF9 artifacts \u6216\u7EDD\u5BF9\u8DEF\u5F84\uFF09\uFF0C\u9ED8\u8BA4 traces/state-graph.json" },
            run: { type: "number", description: "save \u65F6\u53EF\u5148\u8DD1\u4E00\u8F6E\u63A2\u7D22\u518D\u4FDD\u5B58\uFF0C\u503C\u4E3A\u63A2\u7D22\u79D2\u6570\uFF08\u5927\u4E8E 0 \u751F\u6548\uFF09" },
            maxCases: { type: "number", description: "cases \u65F6\u6700\u591A\u751F\u6210\u7684\u7528\u4F8B\u6570\uFF0C\u9ED8\u8BA4 10" },
            maxSteps: { type: "number", description: "cases \u65F6\u5355\u6761\u7528\u4F8B\u7684\u6700\u5927\u52A8\u4F5C\u6570\uFF0C\u9ED8\u8BA4 12" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "analyze";
          const file = stategraph.graphPath(d.artifactsDir, args.file);
          if (action === "save") {
            if (args.run > 0) await TOOL_MAP.get("wxgame_explore").handler({ ...lastGameplay, seconds: args.run });
            const last = getLastGraph();
            if (!last) throw new Error("\u8FD8\u6CA1\u6709\u53EF\u4FDD\u5B58\u7684\u72B6\u6001\u56FE\uFF0C\u8BF7\u5148\u6267\u884C wxgame_explore");
            const existing = last.file !== file && fs.existsSync(file) ? stategraph.load(file) : null;
            const graph2 = existing && stategraph.sameLayout(existing.layout, last.graph.layout) ? stategraph.merge(existing, last.graph) : last.graph;
            stategraph.save(file, graph2);
            return { content: [jsonText({ action, file, nodeCount: graph2.nodes.length, edgeCount: graph2.edges.length, runs: (graph2.runs || []).length })] };
          }
          const graph = stategraph.load(file);
          if (!graph) throw new Error("\u8FD8\u6CA1\u6709\u72B6\u6001\u56FE\uFF0C\u8BF7\u5148\u6267\u884C wxgame_explore");
          if (action === "cases") return { content: [jsonText({ action, file, ...stategraph.generateCases(graph, { maxCases: args.maxCases, maxSteps: args.maxSteps }) })] };
          return { content: [jsonText({ action, file, ...stategraph.analyze(graph) })] };
        }
      },
      {
        name: "wxgame_replay",
        description: "\u56DE\u653E wxgame_explore \u4FDD\u5B58\u7684\u52A8\u4F5C\u5E8F\u5217\uFF08traces/explore-*.json\uFF09\uFF0C\u7528\u4E8E\u7CBE\u786E\u590D\u73B0\u5F02\u5E38\u3002",
        inputSchema: {
          type: "object",
          properties: {
            file: { type: "string", description: "\u52A8\u4F5C\u5E8F\u5217\u6587\u4EF6\uFF08\u76F8\u5BF9 artifacts \u6216\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u5982 traces/explore-<\u65F6\u95F4>.json\uFF09" },
            speed: { type: "number", description: "\u56DE\u653E\u500D\u901F\uFF0C\u9ED8\u8BA4 1" },
            stopOnError: { type: "boolean", description: "\u67D0\u6B65\u5931\u8D25\u662F\u5426\u505C\u6B62\uFF0C\u9ED8\u8BA4 true" }
          },
          required: ["file"]
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const r = await getResolver(d);
          const t = new Tracer(d, { captureCdp: true });
          await t.start().catch(() => null);
          let result;
          try {
            result = await replayActions(d, resolvePath(args.file), {
              speed: args.speed,
              stopOnError: args.stopOnError,
              tracer: t
            });
          } finally {
            const stopped = await t.stop().catch(() => ({ events: [] }));
            if (result) result.anomalies = await r.resolveAnomalies(stopped.events).catch(() => stopped.events);
          }
          return { content: [jsonText(result || { ok: false })] };
        }
      },
      {
        name: "wxgame_visual_check",
        description: "\u89C6\u89C9\u56DE\u5F52\uFF1A\u4E0E\u57FA\u7EBF\u622A\u56FE\u505A\u50CF\u7D20\u7EA7\u5BF9\u6BD4\uFF0C\u8FD4\u56DE\u5DEE\u5F02\u6BD4\u4F8B\u3001\u53D8\u5316\u5305\u56F4\u76D2\u4E0E\u5DEE\u5F02\u56FE\u3002\u4E0D\u4F20 baseline \u65F6\u628A\u5F53\u524D\u753B\u9762\u4FDD\u5B58\u4E3A\u57FA\u7EBF\u3002\u53EF\u7528\u4E8E\u591A\u6A21\u6001\u5224\u65AD\u753B\u9762\u662F\u5426\u6B63\u786E\u3002",
        inputSchema: {
          type: "object",
          properties: {
            baseline: { type: "string", description: "\u57FA\u7EBF\u56FE\u7247\u8DEF\u5F84\uFF08\u76F8\u5BF9 artifacts \u6216\u7EDD\u5BF9\u8DEF\u5F84\uFF09" },
            clip: {
              type: "object",
              description: "\u5BF9\u6BD4\u533A\u57DF\uFF08\u6E38\u620F\u5750\u6807\uFF09",
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" }
              }
            },
            threshold: { type: "number", description: "\u5355\u50CF\u7D20\u5DEE\u5F02\u9608\u503C 0~255\uFF0C\u9ED8\u8BA4 24" },
            ratioThreshold: { type: "number", description: "\u5224\u5B9A\u5931\u8D25\u7684\u5DEE\u5F02\u6BD4\u4F8B\u9608\u503C\uFF0C\u9ED8\u8BA4 0.005" },
            saveCurrent: { type: "string", description: "\u4FDD\u5B58\u5F53\u524D\u622A\u56FE\u6587\u4EF6\u540D\uFF08\u5EFA\u8BAE shots/ \u4E0B\uFF09" },
            inline: {
              oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }],
              description: "\u662F\u5426\u5185\u8054\u5F53\u524D\u622A\u56FE\uFF1Aauto\uFF08\u9ED8\u8BA4\uFF09\u4EC5\u5728\u5BF9\u6BD4\u4E0D\u901A\u8FC7\u65F6\u5185\u8054\u7F29\u653E\u56FE\uFF1Btrue \u603B\u662F\uFF1Bfalse \u4ECE\u4E0D"
            }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const cur = await d.screenshot({ clip: args.clip });
          const currentFile = args.saveCurrent ? d.saveArtifact(args.saveCurrent, cur) : null;
          if (!args.baseline) {
            const name = `baselines/baseline-${stamp()}.png`;
            const saved = d.saveArtifact(name, cur);
            return { content: [jsonText({ baselineSaved: saved, currentFile, bytes: cur.length })] };
          }
          const baseBuf = fs.readFileSync(resolvePath(args.baseline));
          const diff = diffPng(baseBuf, cur, args.threshold === void 0 ? 24 : args.threshold);
          let diffFile = null;
          if (diff.diffBuffer) {
            diffFile = d.saveArtifact(`diffs/visual-diff-${stamp()}.png`, diff.diffBuffer);
          }
          const ratioThreshold = args.ratioThreshold === void 0 ? 5e-3 : args.ratioThreshold;
          const passed = diff.sizeMismatch ? false : diff.diffRatio <= ratioThreshold;
          const content = [
            jsonText({
              ...diff,
              diffBuffer: void 0,
              baseline: resolvePath(args.baseline),
              currentFile,
              diffFile,
              ratioThreshold,
              passed
            })
          ];
          const inline = args.inline === void 0 || args.inline === "auto" ? !passed : args.inline !== false;
          if (inline) {
            const scale = args.clip ? 1 : 0.5;
            content.push({ type: "image", data: (scale === 1 ? cur : await d.screenshot({ scale })).toString("base64"), mimeType: "image/png" });
          }
          return { content };
        }
      },
      {
        name: "wxgame_report",
        description: "\u751F\u6210\u5355\u6587\u4EF6 HTML \u6D4B\u8BD5\u62A5\u544A\u4E0E JUnit XML\uFF1A\u542B\u8FD0\u884C\u6458\u8981\u3001\u81EA\u52A8\u5224\u5F02\u5E38\u3001\u5F02\u5E38\u805A\u7C7B\u4E0E\u4FEE\u590D\u5EFA\u8BAE\u3001\u6027\u80FD\u4E0E\u57FA\u7EBF\u5BF9\u6BD4\u3001\u89C6\u89C9\u5224\u5B9A\u3001\u5F02\u5E38\u5806\u6808\u4E0E\u6E90\u7801\u884C\u5B9A\u4F4D\u3001\u8986\u76D6\u7387\u3001\u65F6\u95F4\u7EBF\u3001\u622A\u56FE\u4E0E\u590D\u73B0\u547D\u4EE4\u3002\u6570\u636E\u53D6\u81EA\u6700\u8FD1\u4E00\u6B21 run / autoplay / explore / ci\u3002",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string", description: "\u62A5\u544A\u6807\u9898" },
            analysis: { type: "string", description: "\u53EF\u9009\u7684 AI \u5F52\u56E0\u6587\u672C\uFF0C\u4F1A\u5199\u5165\u62A5\u544A" },
            embedImages: { type: "boolean", description: "\u662F\u5426\u5185\u5D4C\u5F02\u5E38\u622A\u56FE\uFF0C\u9ED8\u8BA4 true" },
            baseName: { type: "string", description: "\u8F93\u51FA\u6587\u4EF6\u540D\uFF08\u4E0D\u542B\u6269\u5C55\u540D\uFF09" }
          }
        },
        handler: async (args) => {
          if (!lastRun) throw new Error("\u8FD8\u6CA1\u6709\u8FD0\u884C\u8BB0\u5F55\uFF0C\u8BF7\u5148\u6267\u884C wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci");
          const artifactsDir = driver && driver.artifactsDir || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, "artifacts");
          const { baseline } = baselineFor(driver);
          const perf = lastRun.perf || lastPerf || lastRun.run && lastRun.run.performance || null;
          const analysis = analyzeRun({
            anomalies: lastRun.anomalies,
            coverage: lastRun.coverage,
            perf,
            baseline
          });
          lastRun.analysis = analysis;
          const out = writeReport({
            artifactsDir,
            title: args.title,
            run: lastRun.run,
            anomalies: lastRun.anomalies,
            trace: lastRun.trace,
            coverage: lastRun.coverage,
            analysis,
            analysisText: args.analysis,
            embedImages: args.embedImages !== false,
            baseName: args.baseName,
            visual: lastRun.visual || visualFindings
          });
          return { content: [jsonText({ ...out, analysis })] };
        }
      },
      {
        name: "wxgame_analyze",
        description: "\u5BF9\u6700\u8FD1\u4E00\u6B21\u8FD0\u884C\u505A\u81EA\u52A8\u5F02\u5E38\u5F52\u56E0\u3001\u5F02\u5E38\u805A\u7C7B\u4E0E\u4FEE\u590D\u5EFA\u8BAE\u3001\u8986\u76D6\u76F2\u533A\u3001\u6027\u80FD\u56DE\u9000\u5206\u6790\uFF08\u89C4\u5219\u5F15\u64CE\uFF09\uFF0C\u8FD4\u56DE\u5047\u8BBE\u3001\u805A\u7C7B\u3001\u7F6E\u4FE1\u5EA6\u3001\u4EE3\u7801\u5B9A\u4F4D\u4E0E\u5EFA\u8BAE\u8865\u6D4B\u70B9\u3002",
        inputSchema: { type: "object", properties: {} },
        handler: async () => {
          if (!lastRun) throw new Error("\u8FD8\u6CA1\u6709\u8FD0\u884C\u8BB0\u5F55\uFF0C\u8BF7\u5148\u6267\u884C wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci");
          const { baseline } = baselineFor(driver);
          const perf = lastRun.perf || lastPerf || lastRun.run && lastRun.run.performance || null;
          const analysis = analyzeRun({
            anomalies: lastRun.anomalies,
            coverage: lastRun.coverage,
            perf,
            baseline
          });
          lastRun.analysis = analysis;
          return { content: [jsonText(analysis)] };
        }
      },
      {
        name: "wxgame_visual_ai",
        description: "\u591A\u6A21\u6001\u89C6\u89C9\u5224\u5B9A\u3002action=check \u622A\u53D6\u5F53\u524D\u753B\u9762\uFF0C\u505A\u542F\u53D1\u5F0F\u68C0\u67E5\uFF08\u7EAF\u8272\u672A\u6E32\u67D3\u533A\u5757\u7B49\uFF09\u5E76\u5728\u914D\u7F6E\u4E86\u89C6\u89C9\u6A21\u578B\u65F6\u8C03\u7528\u6A21\u578B\u8BC6\u522B UI \u91CD\u53E0/\u7F3A\u5931/\u9519\u4F4D\uFF1Baction=submit \u7531\u4E0A\u5C42\u591A\u6A21\u6001 agent \u770B\u5B8C\u5185\u8054\u622A\u56FE\u540E\u56DE\u4F20 findings\uFF1Baction=get \u8BFB\u53D6\u5DF2\u8BB0\u5F55\u7ED3\u8BBA\uFF1Baction=clear \u6E05\u7A7A\u3002error \u7EA7\u522B\u4F1A\u5E76\u5165\u6700\u8FD1\u4E00\u6B21\u8FD0\u884C\u7684\u5F02\u5E38\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["check", "submit", "get", "clear"], description: "check | submit | get | clear\uFF0C\u9ED8\u8BA4 check" },
            clip: {
              type: "object",
              description: "\u5224\u5B9A\u533A\u57DF\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u9ED8\u8BA4\u6574\u5C4F",
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" }
              }
            },
            inline: {
              oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }],
              description: "check \u65F6\u662F\u5426\u5185\u8054\u622A\u56FE\uFF1Aauto\uFF08\u9ED8\u8BA4\uFF09\u4EC5\u5728\u53D1\u73B0\u95EE\u9898\u6216\u672A\u914D\u7F6E\u89C6\u89C9\u6A21\u578B\u65F6\u5185\u8054\u7F29\u653E\u56FE\uFF1Btrue \u603B\u662F\uFF1Bfalse \u4ECE\u4E0D"
            },
            scale: { type: "number", description: "\u5185\u8054\u56FE\u7F29\u653E\u6BD4\u4F8B\uFF0C\u6574\u5C4F\u9ED8\u8BA4 0.5\uFF0C\u4F20 clip \u65F6\u9ED8\u8BA4 1" },
            save: { type: "string", description: "\u622A\u56FE\u4FDD\u5B58\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts\uFF0C\u622A\u56FE\u7EDF\u4E00\u653E shots/ \u4E0B\uFF09" },
            prompt: { type: "string", description: "\u81EA\u5B9A\u4E49\u89C6\u89C9\u6A21\u578B\u63D0\u793A\u8BCD" },
            findings: {
              type: "array",
              description: "submit \u65F6\u63D0\u4EA4\u7684\u7ED3\u8BBA\u6570\u7EC4\uFF0C\u5143\u7D20\u542B severity/title/detail/region",
              items: {
                type: "object",
                properties: {
                  severity: { type: "string" },
                  title: { type: "string" },
                  detail: { type: "string" },
                  region: {
                    type: "object",
                    properties: {
                      x: { type: "number" },
                      y: { type: "number" },
                      width: { type: "number" },
                      height: { type: "number" }
                    }
                  }
                }
              }
            },
            screenshot: { type: "string", description: "submit \u65F6\u5173\u8054\u7684\u622A\u56FE\u8DEF\u5F84" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "check";
          if (action === "clear") {
            visualFindings = [];
            if (lastRun) lastRun.visual = [];
            return { content: [jsonText({ ok: true, cleared: true })] };
          }
          if (action === "get") {
            return { content: [jsonText({ findings: visualFindings, count: visualFindings.length })] };
          }
          if (action === "submit") {
            const list = Array.isArray(args.findings) ? args.findings : [];
            const shot = args.screenshot ? resolvePath(args.screenshot) : null;
            const normalized = list.map((f) => ({
              at: (/* @__PURE__ */ new Date()).toISOString(),
              source: "agent",
              severity: ["error", "warn", "info"].indexOf(f.severity) >= 0 ? f.severity : "warn",
              title: String(f.title || "\u89C6\u89C9\u95EE\u9898").slice(0, 120),
              detail: String(f.detail || "").slice(0, 600),
              region: f.region || null,
              screenshot: shot
            }));
            recordVisual(normalized);
            return { content: [jsonText({ ok: true, count: normalized.length, findings: normalized })] };
          }
          const full = await d.screenshot({ clip: args.clip });
          const L = await d.layout();
          const result = await analyzeImage(full, { dpr: L.dpr, prompt: args.prompt });
          const shotFile = args.save ? d.saveArtifact(args.save, full) : d.saveArtifact(`shots/visual-${stamp()}.png`, full);
          const issues = (result.issues || []).map((i) => ({
            ...i,
            at: (/* @__PURE__ */ new Date()).toISOString(),
            screenshot: shotFile
          }));
          if (issues.length) recordVisual(issues);
          const visionReady = !!(result.vision && result.vision.configured);
          const needLook = issues.length > 0 || !visionReady;
          const inline = args.inline === void 0 || args.inline === "auto" ? needLook : args.inline !== false;
          const content = [
            jsonText({
              screenshot: shotFile,
              issueCount: issues.length,
              issues,
              heuristic: result.heuristic,
              vision: result.vision,
              inline: inline ? "scaled" : false,
              hint: needLook ? visionReady ? "\u5DF2\u53D1\u73B0\u7591\u4F3C\u95EE\u9898\uFF0C\u5185\u8054\u56FE\u4E3A\u7F29\u653E\u7248\uFF1B\u9700\u8981\u770B\u7EC6\u8282\u65F6\u7528 wxgame_screenshot {clip, scale:1} \u88C1\u526A\u539F\u56FE" : '\u672A\u914D\u7F6E\u89C6\u89C9\u6A21\u578B\uFF08MINIGAME_VISION_ENDPOINT / MINIGAME_VISION_MODEL\uFF09\u3002\u8BF7\u67E5\u770B\u5185\u8054\u622A\u56FE\uFF0C\u518D\u7528 wxgame_visual_ai {action:"submit", findings:[...]} \u56DE\u4F20\u7ED3\u8BBA\u3002' : null
            })
          ];
          if (inline) {
            const scale = args.scale === void 0 ? args.clip ? 1 : 0.5 : args.scale;
            const view = scale === 1 ? full : await d.screenshot({ clip: args.clip, scale });
            content.push({ type: "image", data: view.toString("base64"), mimeType: "image/png" });
          }
          return { content };
        }
      },
      {
        name: "wxgame_perf",
        description: "\u6027\u80FD\uFF1A\u57FA\u7EBF\u5BF9\u6BD4\u3001\u5E27\u7A33\u5B9A\u6027\u5206\u6790\u3001\u4F4E\u7AEF\u673A CPU \u964D\u901F\u3001CPU \u706B\u7130\u5B9A\u4F4D\u3002action=frames \u7EDF\u8BA1 P95/P99 \u5E27\u65F6\u95F4\u4E0E\u957F\u5E27\u5360\u6BD4\u5E76\u5728\u5361\u987F\u65F6\u622A\u56FE\uFF1Baction=throttle \u6309\u500D\u7387\u964D\u4F4E CPU\uFF08rate=1 \u6062\u590D\uFF09\uFF0C\u4F20 seconds \u5219\u964D\u901F\u540E\u987A\u5E26\u505A\u4E00\u6B21\u5E27\u7EDF\u8BA1\uFF1Baction=profile \u91C7\u6837 seconds \u79D2\u7ED9\u51FA\u81EA\u8017\u65F6 top-N \u51FD\u6570\uFF08\u5E26 sourceMap \u6E90\u7801\u884C\uFF09\uFF0C\u5B8C\u6574 .cpuprofile \u843D\u76D8\u53EF\u62D6\u8FDB Chrome DevTools\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["get", "baseline", "compare", "frames", "throttle", "profile"], description: "get | baseline | compare | frames | throttle | profile\uFF0C\u9ED8\u8BA4 get" },
            file: { type: "string", description: "\u57FA\u7EBF\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts \u76EE\u5F55\uFF0C\u4E0D\u80FD\u542B ..\uFF09\uFF0C\u9ED8\u8BA4 baselines/perf-baseline.json" },
            fpsDropPct: { type: "number", description: "FPS \u4E0B\u964D\u5224\u5B9A\u9608\u503C\uFF08%\uFF09\uFF0C\u9ED8\u8BA4 15" },
            heapGrowPct: { type: "number", description: "\u5806\u5185\u5B58\u589E\u957F\u5224\u5B9A\u9608\u503C\uFF08%\uFF09\uFF0C\u9ED8\u8BA4 30" },
            seconds: { type: "number", description: "frames / throttle / profile \u7684\u91C7\u6837\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 5" },
            longFrameRatioMax: { type: "number", description: "frames\uFF1A\u957F\u5E27\uFF08>33ms\uFF09\u5360\u6BD4\u4E0A\u9650\uFF0C\u9ED8\u8BA4 0.05" },
            p99MaxMs: { type: "number", description: "frames\uFF1AP99 \u5E27\u65F6\u95F4\u4E0A\u9650\uFF08\u6BEB\u79D2\uFF09\uFF0C\u9ED8\u8BA4 50" },
            rate: { type: "number", description: "throttle\uFF1ACPU \u964D\u901F\u500D\u7387\uFF0C\u4F4E\u7AEF\u673A\u5E38\u7528 4 \u6216 6\uFF0C1 \u8868\u793A\u6062\u590D" },
            topN: { type: "number", description: "profile\uFF1A\u8FD4\u56DE\u81EA\u8017\u65F6\u524D N \u7684\u51FD\u6570\uFF0C\u9ED8\u8BA4 10" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "get";
          const { file: defaultFile, baseline } = baselineFor(d);
          const file = args.file ? safeWritePath(args.file, d.artifactsDir) : defaultFile;
          const perf = lastRun && lastRun.perf || lastPerf || lastRun && lastRun.run && lastRun.run.performance || null;
          if (action === "frames") {
            const seconds = args.seconds === void 0 ? 5 : args.seconds;
            const res = await measureFrames(d, { seconds, longFrameRatioMax: args.longFrameRatioMax, p99MaxMs: args.p99MaxMs });
            res.cpuThrottle = await getCpuThrottle(d);
            attachSection("frames", res, res.anomalies);
            return { content: [jsonText(res)] };
          }
          if (action === "profile") {
            const seconds = args.seconds === void 0 ? 5 : args.seconds;
            const topN = args.topN === void 0 ? 10 : args.topN;
            const saveFile = safeWritePath("cpuprofile/cpu-" + stamp() + ".cpuprofile", d.artifactsDir);
            const res = await profileCpu(d, { seconds, topN, resolver: await getResolver(d).catch(() => null), saveFile });
            if (!res.ok) throw new Error(res.reason);
            attachSection("cpuProfile", res, []);
            return { content: [jsonText(res)] };
          }
          if (action === "throttle") {
            const throttle = await setCpuThrottle(d, args.rate === void 0 ? 4 : args.rate);
            const out = { ...throttle };
            if (throttle.throttled && args.seconds !== 0) {
              out.frames = await measureFrames(d, {
                seconds: args.seconds === void 0 ? 5 : args.seconds,
                longFrameRatioMax: args.longFrameRatioMax,
                p99MaxMs: args.p99MaxMs
              });
              attachSection("framesThrottled", out.frames, out.frames.anomalies);
            }
            if (throttle.throttled) {
              out.hint = 'CPU \u5DF2\u964D\u901F\uFF1A\u73B0\u5728\u8DD1 wxgame_autoplay / wxgame_perf {action:"compare"} \u5BF9\u6BD4\u964D\u901F\u540E\u7684\u8868\u73B0\uFF1B\u6D4B\u5B8C\u7528 {action:"throttle", rate:1} \u6062\u590D';
            }
            return { content: [jsonText(out)] };
          }
          if (action === "baseline") {
            if (!perf) throw new Error("\u8FD8\u6CA1\u6709\u6027\u80FD\u6570\u636E\uFF0C\u8BF7\u5148\u6267\u884C wxgame_explore / wxgame_autoplay / wxgame_ci");
            const saved = saveBaseline(file, perf, {
              mode: lastRun && lastRun.run && lastRun.run.mode || null,
              source: "wxgame_perf"
            });
            return { content: [jsonText({ saved, performance: perf })] };
          }
          if (action === "compare") {
            const result = comparePerf(perf, baseline, {
              fpsDropPct: args.fpsDropPct,
              heapGrowPct: args.heapGrowPct
            });
            return { content: [jsonText({ ...result, baselineFile: file, performance: perf })] };
          }
          return {
            content: [
              jsonText({
                performance: perf,
                baselineFile: file,
                baseline: baseline ? { at: baseline.at, mode: baseline.mode, performance: baseline.performance } : null
              })
            ]
          };
        }
      },
      {
        name: "wxgame_ci",
        description: "\u4E00\u6761\u547D\u4EE4\u8DD1\u5B8C\u6574\u6D41\u6C34\u7EBF\uFF08\u8FFD\u8E2A + \u8986\u76D6\u7387 + \u6027\u80FD + \u63A2\u7D22/\u81EA\u52A8\u6E38\u73A9 + \u5F02\u5E38\u5F52\u56E0\u805A\u7C7B + \u57FA\u7EBF\u5BF9\u6BD4 + HTML/JUnit \u62A5\u544A\uFF09\uFF0C\u8FD4\u56DE passed \u4E0E exitCode\u3002\u73A9\u6CD5\u53C2\u6570\u4E0D\u4F20\u65F6\u7EE7\u627F\u6700\u8FD1\u4E00\u6B21 autoplay / explore \u7684\u914D\u7F6E\u3002",
        inputSchema: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["explore", "autoplay"], description: "explore | autoplay\uFF0C\u9ED8\u8BA4 explore" },
            seconds: { type: "number", description: "\u8FD0\u884C\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 20" },
            maxActions: { type: "number", description: "explore \u6700\u591A\u52A8\u4F5C\u6570\uFF0C0 \u8868\u793A\u53EA\u6309\u65F6\u957F" },
            maxGames: { type: "number", description: "autoplay \u6700\u591A\u5C40\u6570\uFF0C0 \u8868\u793A\u53EA\u6309\u65F6\u957F" },
            coverageGuided: { type: "boolean", description: "explore \u662F\u5426\u8986\u76D6\u7387\u589E\u76CA\u9A71\u52A8\uFF0C\u9ED8\u8BA4 true" },
            updateBaseline: { type: "boolean", description: "\u662F\u5426\u66F4\u65B0\u6027\u80FD\u57FA\u7EBF\uFF08\u57FA\u7EBF\u4E0D\u5B58\u5728\u65F6\u81EA\u52A8\u66F4\u65B0\uFF09" },
            fpsDropPct: { type: "number", description: "FPS \u4E0B\u964D\u5224\u5B9A\u9608\u503C\uFF08%\uFF09\uFF0C\u9ED8\u8BA4 15" },
            heapGrowPct: { type: "number", description: "\u5806\u5185\u5B58\u589E\u957F\u5224\u5B9A\u9608\u503C\uFF08%\uFF09\uFF0C\u9ED8\u8BA4 30" },
            title: { type: "string", description: "\u62A5\u544A\u6807\u9898" },
            baseName: { type: "string", description: "\u62A5\u544A\u6587\u4EF6\u540D\uFF08\u4E0D\u542B\u6269\u5C55\u540D\uFF09" },
            embedImages: { type: "boolean", description: "\u62A5\u544A\u662F\u5426\u5185\u5D4C\u56FE\u7247\uFF0C\u9ED8\u8BA4 true" },
            strictWarnings: { type: "boolean", description: "\u662F\u5426\u628A console.warn \u544A\u8B66\u4E5F\u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false" },
            summaryOnly: { type: "boolean", description: "\u53EA\u8FD4\u56DE\u6458\u8981\uFF08\u805A\u7C7B\u660E\u7EC6\u843D\u76D8\uFF0C\u8DEF\u5F84\u89C1 detailFile\uFF09\uFF0C\u9ED8\u8BA4 true" },
            ...SCREENCAST_PARAMS
          }
        },
        outputSchema: {
          type: "object",
          properties: {
            passed: { type: "boolean" },
            exitCode: { type: "number" },
            mode: { type: "string" },
            anomalies: { type: "number" },
            anomalyKinds: { type: "array", items: { type: "string" } },
            anomalyPreview: { type: "array", items: { type: "object", additionalProperties: true } },
            warnings: { type: "number" },
            clusters: { type: "array", items: { type: "object", additionalProperties: true } },
            clusterCount: { type: "number" },
            coverage: { type: ["object", "null"], additionalProperties: true },
            coverageDelta: { type: ["object", "null"], additionalProperties: true },
            perf: { type: ["object", "null"], additionalProperties: true },
            perfBaseline: { type: ["object", "null"], additionalProperties: true },
            perfRegression: { type: ["object", "null"], additionalProperties: true },
            report: { type: ["object", "null"], additionalProperties: true },
            baselineFile: { type: "string" },
            baselineSaved: { type: ["object", "null"], additionalProperties: true },
            summaryOnly: { type: "boolean" },
            detailFile: { type: ["string", "null"] }
          },
          required: ["passed", "exitCode"],
          additionalProperties: true
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const gameplay = inheritGameplay(args);
          if (tracer) {
            await tracer.stop().catch(() => null);
            tracer = null;
          }
          if (coverage) {
            await coverage.stop().catch(() => null);
            coverage = null;
          }
          const { file: baseFile } = baselineFor(d);
          const bundle = await screencast.wrap(
            d,
            args,
            () => runSession(d, {
              mode: args.mode,
              seconds: args.seconds,
              maxActions: args.maxActions,
              maxGames: args.maxGames,
              coverageGuided: args.coverageGuided,
              ...gameplay,
              thresholds: { fpsDropPct: args.fpsDropPct, heapGrowPct: args.heapGrowPct },
              baselineFile: baseFile,
              title: args.title,
              baseName: args.baseName,
              embedImages: args.embedImages,
              visual: visualFindings,
              invariants: getInvariants().list().length ? getInvariants() : null,
              strictWarnings: args.strictWarnings === true,
              onLog: (line) => process.stderr.write(line + "\n")
            })
          );
          const baselineExists = fs.existsSync(baseFile);
          let baselineSaved = null;
          if (bundle.perf && (args.updateBaseline || !baselineExists)) {
            baselineSaved = saveBaseline(baseFile, bundle.perf, { mode: bundle.mode, source: "wxgame_ci" });
          }
          tracer = bundle._tracer || null;
          coverage = bundle._coverage || null;
          lastPerf = bundle.perf || null;
          lastRun = {
            run: bundle.summary,
            anomalies: bundle.summary.anomalies || [],
            trace: bundle.summary.trace || [],
            coverage: bundle.coverage || null,
            perf: lastPerf,
            visual: visualFindings
          };
          const anomalyList = bundle.summary.anomalies || [];
          const warningCount = (bundle.warnings || []).length;
          const strictWarnFail = args.strictWarnings === true && warningCount > 0;
          const passed = bundle.passed || args.updateBaseline === true && anomalyList.length === 0 && !strictWarnFail;
          const clusters = bundle.analysis.clusters;
          const out = {
            passed,
            exitCode: passed ? 0 : 1,
            mode: bundle.mode,
            anomalies: anomalyList.length,
            anomalyKinds: bundle.summary.anomalyKinds || [],
            anomalyPreview: anomalyList.slice(0, 5).map((a) => ({ kind: a.kind, brief: a.brief || a.message || "" })),
            warnings: warningCount,
            clusterCount: Array.isArray(clusters) ? clusters.length : 0,
            coverage: bundle.coverage && bundle.coverage.totals ? bundle.coverage.totals : null,
            coverageDelta: bundle.summary.coverageDelta || null,
            perf: bundle.perf,
            perfBaseline: bundle.baseline ? bundle.baseline.performance : null,
            perfRegression: bundle.perfRegression,
            report: bundle.report,
            baselineFile: baseFile,
            baselineSaved,
            screencast: bundle.screencast || void 0,
            inheritedGameplay: Object.keys(pickGameplay(args)).length ? void 0 : gameplay
          };
          if (out.coverageDelta && Array.isArray(out.coverageDelta.cells)) {
            const { cells, ...rest } = out.coverageDelta;
            out.coverageDelta = { ...rest, cellCount: cells.length };
          }
          if (args.summaryOnly !== false) {
            try {
              out.detailFile = d.saveArtifact(
                `traces/ci-${stamp()}.json`,
                Buffer.from(
                  JSON.stringify({ ...out, clusters, warnings: bundle.warnings || [], analysis: bundle.analysis }, null, 2)
                )
              );
            } catch (e) {
              out.clusters = clusters;
            }
            out.summaryOnly = true;
          } else {
            out.clusters = clusters;
          }
          return {
            content: [jsonText(out), ...screencastImages({ screencast: out.screencast, anomalyCount: out.anomalies }, inlineKeyframeCount(args, { screencast: out.screencast, anomalyCount: out.anomalies }))],
            structuredContent: out
          };
        }
      },
      {
        name: "wxgame_preflight",
        description: "\u4E0A\u7EBF\u524D\u81EA\u68C0\uFF1A\u68C0\u67E5\u5FC5\u9700 wx API\u3001\u57FA\u7840\u5E93\u7248\u672C\u3001\u7A97\u53E3\u4FE1\u606F\u4E0E\u9996\u5E27/\u9996\u5C4F\u8017\u65F6\u3002action=check \u68C0\u6D4B\u5F53\u524D\u9875\u9762\uFF1Baction=startup \u5148\u91CD\u8F7D\u518D\u6D4B\u51B7\u542F\u52A8\uFF08\u4F1A\u9500\u6BC1\u5F53\u524D\u9875\u9762\uFF0C\u653E\u6D41\u7A0B\u6700\u540E\uFF09\u3002\u82E5\u5F53\u524D\u5F00\u53D1\u8005\u5DE5\u5177\u7248\u672C\u91CD\u8F7D\u540E\u4E0D\u91CD\u5EFA\u6A21\u62DF\u5668\uFF0C\u8FD4\u56DE restartUnsupported:true \u4E0E\u6062\u590D\u63D0\u793A\u3002\u7F3A\u5931 API \u6216\u542F\u52A8\u8FC7\u6162\u4F1A\u4EA7\u51FA\u9AD8\u4F18\u5148\u7EA7\u5F02\u5E38\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["check", "startup"], description: "check | startup\uFF0C\u9ED8\u8BA4 check" },
            apis: { type: "array", items: { type: "string" }, description: "\u81EA\u5B9A\u4E49\u5FC5\u9700 API \u5217\u8868" },
            firstFrameTimeoutMs: { type: "number", description: "\u9996\u5E27\u68C0\u6D4B\u8D85\u65F6\uFF0C\u9ED8\u8BA4 10000" },
            slowStartMs: { type: "number", description: "\u9996\u5E27\u6162\u542F\u52A8\u9608\u503C\uFF0C\u9ED8\u8BA4 5000" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "check";
          if (action === "startup") {
            if (tracer) {
              await tracer.stop().catch(() => null);
              tracer = null;
            }
            let reloaded = false;
            try {
              await d.cdp.reload({ timeoutMs: 8e3 });
              reloaded = true;
            } catch (e) {
            }
            if (!reloaded) {
              const target = await waitForTarget({ port: d.port || 9222, timeoutMs: 12e3 });
              if (!target) {
                const res2 = {
                  action,
                  at: (/* @__PURE__ */ new Date()).toISOString(),
                  mode: "preflight",
                  ok: false,
                  restartUnsupported: true,
                  hint: "\u5F53\u524D\u5F00\u53D1\u8005\u5DE5\u5177\u7248\u672C Page.reload \u540E\u4E0D\u4F1A\u91CD\u5EFA\u6A21\u62DF\u5668\u9875\u9762\uFF08\u76EE\u6807\u5DF2\u6D88\u5931\uFF09\u3002\u8BF7\u5728\u5F00\u53D1\u8005\u5DE5\u5177\u4E2D\u91CD\u65B0\u201C\u7F16\u8BD1\u201D\uFF0C\u7B49\u9996\u5C4F\u51FA\u73B0\u540E\u8C03\u7528 wxgame_attach\uFF0C\u518D\u7528 action=check \u6D4B\u9996\u5E27\uFF1B\u6216\u6539\u7528 wxgame_lifecycle trigger \u9A8C\u8BC1\u524D\u540E\u53F0\u3002",
                  anomalies: [{ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "restart_failed", brief: "Page.reload \u540E\u6A21\u62DF\u5668\u9875\u9762\u672A\u6062\u590D", severity: "high" }],
                  anomalyCount: 1
                };
                attachSection("preflight", res2, res2.anomalies);
                return { content: [jsonText(res2)] };
              }
              await d.attach({ calibrate: false }).catch(() => null);
            }
          }
          const res = await runPreflight(d, {
            apis: args.apis,
            firstFrameTimeoutMs: args.firstFrameTimeoutMs,
            slowStartMs: args.slowStartMs
          });
          res.action = action;
          attachSection("preflight", res, res.anomalies);
          return { content: [jsonText(res)] };
        }
      },
      {
        name: "wxgame_network",
        description: "\u7F51\u7EDC\uFF1A\u76D1\u6D4B\u8BF7\u6C42\u4E0E\u5931\u8D25\u3001\u5F31\u7F51/\u79BB\u7EBF\u6A21\u62DF\u3001\u8D44\u6E90\u52A0\u8F7D\u5931\u8D25\u6CE8\u5165\u3001\u8BF7\u6C42\u5F55\u5236\u4E0E\u56DE\u653E\u3002action=emulate \u5F31\u7F51 | record \u5F55\u5236 | recordStop \u505C\u6B62\u5E76\u843D\u76D8 | replay \u56DE\u653E | injectFail \u6CE8\u5165\u5931\u8D25 | restore \u6062\u590D\u5168\u90E8\u7F51\u7EDC\u8BBE\u7F6E\u3002\u5931\u8D25\u4F1A\u5E76\u5165\u62A5\u544A\u4E0E CI \u5224\u5B9A\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["start", "stop", "get", "emulate", "restore", "clear", "record", "recordStop", "replay", "injectFail"],
              description: "start | stop | get | emulate | restore | clear | record | recordStop | replay | injectFail\uFF0C\u9ED8\u8BA4 get"
            },
            latencyMs: { type: "number", description: "emulate\uFF1A\u6A21\u62DF\u5EF6\u8FDF\uFF08\u6BEB\u79D2\uFF09" },
            downloadKbps: { type: "number", description: "emulate\uFF1A\u4E0B\u8F7D\u9650\u901F KB/s\uFF0C0 \u4E0D\u9650\u901F" },
            uploadKbps: { type: "number", description: "emulate\uFF1A\u4E0A\u4F20\u9650\u901F KB/s\uFF0C0 \u4E0D\u9650\u901F" },
            offline: { type: "boolean", description: "emulate\uFF1A\u662F\u5426\u6A21\u62DF\u79BB\u7EBF" },
            file: { type: "string", description: "recordStop / replay\uFF1A\u5F55\u5236\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts \u76EE\u5F55\uFF0C\u5F55\u5236\u6587\u4EF6\u7EDF\u4E00\u653E traces/ \u4E0B\uFF09" },
            strict: { type: "boolean", description: "replay\uFF1A\u672A\u5F55\u5236\u7684\u8BF7\u6C42\u662F\u5426\u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false\uFF08\u653E\u884C\uFF09" },
            urlPattern: { type: "string", description: 'injectFail\uFF1AURL \u6B63\u5219\uFF0C\u5982 "\\.png(\\?|$)"\uFF0C\u9ED8\u8BA4\u5339\u914D\u5168\u90E8' },
            resourceType: { type: "string", description: "injectFail\uFF1A\u8D44\u6E90\u7C7B\u578B\uFF0C\u5982 Image / Media / Script / XHR / Font\uFF0C\u4E0D\u4F20\u5219\u4E0D\u9650" },
            mode: { type: "string", enum: ["fail", "slow"], description: "injectFail\uFF1Afail \u76F4\u63A5\u5931\u8D25\uFF08\u9ED8\u8BA4\uFF09\uFF0Cslow \u5EF6\u8FDF\u653E\u884C\u6A21\u62DF\u8D85\u65F6" },
            errorReason: { type: "string", description: "injectFail\uFF1A\u5931\u8D25\u539F\u56E0\uFF0C\u5982 Failed / TimedOut / ConnectionRefused / InternetDisconnected\uFF0C\u9ED8\u8BA4 Failed" },
            delayMs: { type: "number", description: "injectFail\uFF1Aslow \u6A21\u5F0F\u7684\u5EF6\u8FDF\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 30000" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "get";
          if (action === "start") {
            if (networkMonitor) await networkMonitor.stop().catch(() => null);
            networkMonitor = new NetworkMonitor(d);
            const started = await networkMonitor.start();
            return { content: [jsonText(started)] };
          }
          if (action === "stop") {
            if (!networkMonitor) return { content: [jsonText({ stopped: false, reason: "\u672A\u542F\u52A8\u7F51\u7EDC\u76D1\u6D4B" })] };
            const summary2 = await networkMonitor.stop();
            networkMonitor = null;
            attachSection("network", summary2);
            return { content: [jsonText({ stopped: true, ...summary2 })] };
          }
          if (action === "emulate") {
            const net = await ensureNetwork(d);
            const throttle = await net.emulate({
              offline: args.offline === true,
              latencyMs: args.latencyMs,
              downloadKbps: args.downloadKbps,
              uploadKbps: args.uploadKbps
            });
            return { content: [jsonText({ emulated: true, throttle })] };
          }
          if (action === "record") {
            const net = await ensureNetwork(d);
            return { content: [jsonText({ ...await net.startRecord(), hint: '\u64CD\u4F5C\u6E38\u620F\u4EA7\u751F\u8BF7\u6C42\u540E\uFF0C\u7528 {action:"recordStop"} \u505C\u6B62\u5E76\u843D\u76D8' })] };
          }
          if (action === "recordStop") {
            if (!networkMonitor || !networkMonitor.recording) {
              return { content: [jsonText({ recorded: false, reason: '\u5F53\u524D\u6CA1\u6709\u5728\u5F55\u5236\uFF0C\u5148\u6267\u884C {action:"record"}' })] };
            }
            return { content: [jsonText(await networkMonitor.stopRecord(d.artifactPath(args.file || `traces/network-rec-${stamp()}.json`)))] };
          }
          if (action === "replay") {
            const net = await ensureNetwork(d);
            const r = await net.startReplay(resolvePath(args.file), { strict: args.strict === true });
            return {
              content: [
                jsonText({
                  ...r,
                  hint: "\u56DE\u653E\u53EA\u62E6\u622A\u5F00\u542F\u540E\u53D1\u51FA\u7684\u8BF7\u6C42\uFF1B\u5DF2\u7F13\u5B58\u7684\u8D44\u6E90\u4E0D\u4F1A\u91CD\u65B0\u8BF7\u6C42\uFF0C\u9700\u8981\u786E\u5B9A\u6027\u7ED3\u679C\u65F6\u53EF\u5148\u91CD\u8F7D\u9875\u9762"
                })
              ]
            };
          }
          if (action === "injectFail") {
            const net = await ensureNetwork(d);
            const r = await net.injectFail({
              urlPattern: args.urlPattern,
              resourceType: args.resourceType || null,
              mode: args.mode,
              delayMs: args.delayMs === void 0 ? 3e4 : args.delayMs,
              errorReason: args.errorReason
            });
            return {
              content: [
                jsonText({
                  ...r,
                  hint: '\u6CE8\u5165\u53EA\u5F71\u54CD\u4E4B\u540E\u53D1\u51FA\u7684\u8BF7\u6C42\uFF1B\u5DF2\u52A0\u8F7D\u7684\u8D44\u6E90\u4E0D\u4F1A\u91CD\u65B0\u8BF7\u6C42\uFF0C\u53EF\u914D\u5408\u91CD\u8F7D\u9875\u9762\u9A8C\u8BC1\u3002\u6D4B\u5B8C\u7528 {action:"restore"} \u6062\u590D'
                })
              ]
            };
          }
          if (action === "restore") {
            const net = await ensureNetwork(d);
            const r = await net.restore();
            return { content: [jsonText(r)] };
          }
          if (action === "clear") {
            const net = await ensureNetwork(d);
            return { content: [jsonText(net.clear())] };
          }
          if (!networkMonitor) return { content: [jsonText({ running: false, note: "\u672A\u542F\u52A8\u7F51\u7EDC\u76D1\u6D4B\uFF0C\u5148 action=start" })] };
          const summary = networkMonitor.summary();
          attachSection("network", summary);
          return { content: [jsonText({ running: networkMonitor.running, ...summary })] };
        }
      },
      {
        name: "wxgame_fuzz",
        description: "\u8F93\u5165\u9C81\u68D2\u6027\u6D4B\u8BD5\uFF1A\u968F\u673A\u6267\u884C\u591A\u70B9\u89E6\u63A7\u3001\u8FDE\u70B9\u3001\u8D8A\u754C\u70B9\u51FB\u3001\u957F\u6309\u4E0E\u5FEB\u901F\u62D6\u62FD\uFF0C\u5E76\u505A\u70B9\u51FB\u54CD\u5E94\u6027\uFF08\u6B7B\u533A\uFF09\u68C0\u6D4B\u3002\u53EF\u6307\u5B9A seed \u590D\u73B0\uFF1B\u5F02\u5E38\u4ECD\u8D70 tracer \u4E0E\u6E90\u7801\u884C\u5B9A\u4F4D\u3002",
        inputSchema: {
          type: "object",
          properties: {
            seconds: { type: "number", description: "\u8FD0\u884C\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 15" },
            maxActions: { type: "number", description: "\u6700\u591A\u52A8\u4F5C\u6570\uFF0C0 \u8868\u793A\u53EA\u6309\u65F6\u957F" },
            intervalMs: { type: "number", description: "\u52A8\u4F5C\u95F4\u9694\uFF0C\u9ED8\u8BA4 120" },
            seed: { type: "number", description: "\u968F\u673A\u79CD\u5B50\uFF0C\u7528\u4E8E\u590D\u73B0" },
            checkResponse: { type: "boolean", description: "\u662F\u5426\u68C0\u6D4B\u70B9\u51FB\u540E\u753B\u9762\u662F\u5426\u53D8\u5316\uFF0C\u9ED8\u8BA4 true" },
            responseEvery: { type: "number", description: "\u6BCF N \u4E2A\u52A8\u4F5C\u62BD\u68C0\u4E00\u6B21\u54CD\u5E94\u6027\uFF0C\u9ED8\u8BA4 2" },
            flagDeadZones: { type: "boolean", description: "\u662F\u5426\u628A\u7591\u4F3C\u6B7B\u533A\u5224\u4E3A\u5F02\u5E38\uFF0C\u9ED8\u8BA4 false" },
            strictWarnings: { type: "boolean", description: "\u662F\u5426\u628A console.warn \u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          await getResolver(d);
          if (tracer) await tracer.stop().catch(() => null);
          tracer = new Tracer(d, { captureCdp: true });
          await tracer.start().catch(() => null);
          const out = await runFuzz(d, {
            seconds: args.seconds,
            maxActions: args.maxActions,
            intervalMs: args.intervalMs,
            seed: args.seed,
            checkResponse: args.checkResponse !== false,
            responseEvery: args.responseEvery,
            flagDeadZones: args.flagDeadZones === true,
            strictWarnings: args.strictWarnings === true,
            tracer,
            onLog: (line) => process.stderr.write(line + "\n")
          });
          attachSection("fuzz", out, out.anomalies);
          return { content: [jsonText(out)] };
        }
      },
      {
        name: "wxgame_soak",
        description: "\u957F\u7A33\u6D4B\u8BD5\uFF1A\u6301\u7EED\u8FD0\u884C\u5E76\u91C7\u6837 FPS \u4E0E\u5806\u5185\u5B58\uFF0C\u68C0\u6D4B\u5185\u5B58\u589E\u957F\u8D8B\u52BF\u3001\u9519\u8BEF\u7D2F\u79EF\u4E0E\u4F4E\u5E27\u7387\uFF1BrestartEveryMs>0 \u65F6\u5468\u671F\u6027\u91CD\u542F\u9A8C\u8BC1\u6062\u590D\u80FD\u529B\u3002",
        inputSchema: {
          type: "object",
          properties: {
            seconds: { type: "number", description: "\u8FD0\u884C\u65F6\u957F\uFF08\u79D2\uFF09\uFF0C\u9ED8\u8BA4 60" },
            intervalMs: { type: "number", description: "\u4E3B\u5FAA\u73AF\u95F4\u9694\uFF0C\u9ED8\u8BA4 200" },
            sampleMs: { type: "number", description: "\u5185\u5B58\u91C7\u6837\u95F4\u9694\uFF0C\u9ED8\u8BA4 2000" },
            heapGrowPct: { type: "number", description: "\u5806\u589E\u957F\u544A\u8B66\u9608\u503C\uFF08%\uFF09\uFF0C\u9ED8\u8BA4 25" },
            restartEveryMs: { type: "number", description: "\u6BCF\u9694\u591A\u4E45\u91CD\u542F\u4E00\u6B21\uFF08\u6BEB\u79D2\uFF09\uFF0C0 \u4E0D\u91CD\u542F" },
            restartMode: {
              type: "string",
              enum: ["reload", "tap"],
              description: "reload = Page.reload\uFF1Btap = \u70B9\u51FB\u6E38\u620F\u5185\u91CD\u5F00\u6309\u94AE\uFF08\u66F4\u901A\u7528\uFF09\uFF0C\u9ED8\u8BA4 reload"
            },
            restartX: { type: "number", description: "restartMode=tap \u65F6\u7684\u91CD\u5F00\u6309\u94AE X\uFF08\u6E38\u620F\u5750\u6807\uFF09" },
            restartY: { type: "number", description: "restartMode=tap \u65F6\u7684\u91CD\u5F00\u6309\u94AE Y\uFF08\u6E38\u620F\u5750\u6807\uFF09" },
            fpsSource: {
              type: "string",
              enum: ["auto", "probe", "databus"],
              description: "FPS \u6765\u6E90\uFF1Aauto \u4F18\u5148\u6E38\u620F\u5E27\u53F7\u3001\u5176\u6B21\u6E32\u67D3\u63A2\u9488\uFF1Bprobe \u53EA\u770B\u6E32\u67D3\u63A2\u9488\uFF1Bdatabus \u53EA\u770B\u6E38\u620F\u5E27\u53F7"
            },
            leakCheck: { type: "boolean", description: "\u662F\u5426\u76D1\u63A7\u76D1\u542C\u5668/\u5B9A\u65F6\u5668\u6CC4\u6F0F\uFF08\u51C0\u589E\u957F\u8D85\u9608\u503C\u5224\u4E3A listener_leak\uFF09\uFF0C\u9ED8\u8BA4 false" },
            leakThreshold: { type: "number", description: "\u6CC4\u6F0F\u5224\u5B9A\uFF1A\u51C0\u589E\u957F\u8D85\u8FC7\u591A\u5C11\u7B97\u6CC4\u6F0F\uFF0C\u9ED8\u8BA4 50" },
            strictWarnings: { type: "boolean", description: "\u662F\u5426\u628A console.warn \u5224\u4E3A\u5931\u8D25\uFF0C\u9ED8\u8BA4 false" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          await getResolver(d);
          if (tracer) await tracer.stop().catch(() => null);
          tracer = new Tracer(d, { captureCdp: true });
          await tracer.start().catch(() => null);
          const out = await runSoak(d, {
            seconds: args.seconds,
            intervalMs: args.intervalMs,
            sampleMs: args.sampleMs,
            heapGrowPct: args.heapGrowPct,
            restartEveryMs: args.restartEveryMs,
            restartMode: args.restartMode,
            restartX: args.restartX,
            restartY: args.restartY,
            fpsSource: args.fpsSource,
            leakCheck: args.leakCheck === true,
            leakThreshold: args.leakThreshold,
            strictWarnings: args.strictWarnings === true,
            tracer,
            onLog: (line) => process.stderr.write(line + "\n")
          });
          attachSection("stability", out, out.anomalies);
          return { content: [jsonText(out)] };
        }
      },
      {
        name: "wxgame_lifecycle",
        description: "\u751F\u547D\u5468\u671F\u6D4B\u8BD5\uFF1A\u5B89\u88C5\u94A9\u5B50\u540E\u5408\u6210\u89E6\u53D1 hide/show/memoryWarning/audioInterruption*/windowResize\uFF0C\u9A8C\u8BC1\u72B6\u6001\u53EF\u8BFB\u3001\u5E27\u7EE7\u7EED\u63A8\u8FDB\u4E14\u4E0D\u9ED1\u5C4F\u3002\u6CE8\u610F\u89E6\u53D1\u7684\u662F\u6E38\u620F\u6CE8\u518C\u7684\u56DE\u8C03\uFF0C\u4E0D\u7B49\u540C\u771F\u673A\u524D\u540E\u53F0\u3002action=restart \u4E3A\u5B9E\u9A8C\u6027\u80FD\u529B\uFF1A\u901A\u8FC7 Page.reload \u5C1D\u8BD5\u6062\u590D\uFF0C\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u4E0B\u53EF\u80FD\u65E0\u6CD5\u91CD\u65B0\u62C9\u8D77\u6E38\u620F\uFF0C\u5931\u8D25\u65F6\u4F1A\u8FD4\u56DE\u66FF\u4EE3\u64CD\u4F5C\u63D0\u793A\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["install", "trigger", "restart", "get"],
              description: "install | trigger | restart | get\uFF0C\u9ED8\u8BA4 get"
            },
            event: {
              type: "string",
              enum: ["hide", "show", "memoryWarning", "audioInterruptionBegin", "audioInterruptionEnd", "windowResize"],
              description: "hide | show | memoryWarning | audioInterruptionBegin | audioInterruptionEnd | windowResize"
            },
            settleMs: { type: "number", description: "\u89E6\u53D1\u540E\u7B49\u5F85\u65F6\u95F4\uFF0C\u9ED8\u8BA4 400" },
            observeMs: { type: "number", description: "\u89C2\u5BDF\u5E27\u63A8\u8FDB\u7684\u7B49\u5F85\u65F6\u95F4\uFF0C\u9ED8\u8BA4 600" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "get";
          if (action === "install") {
            const r = await lifecycle.install(d);
            return { content: [jsonText(r)] };
          }
          if (action === "trigger") {
            const r = await lifecycle.trigger(d, args.event || "hide", { settleMs: args.settleMs, observeMs: args.observeMs });
            appendLifecycle(r);
            return { content: [jsonText(r)] };
          }
          if (action === "restart") {
            const r = await lifecycle.restart(d);
            if (r.ok === false) {
              r.hint = "Page.reload \u5728\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u4E0B\u53EF\u80FD\u65E0\u6CD5\u91CD\u65B0\u62C9\u8D77\u6E38\u620F\uFF1A\u8BF7\u5728\u5F00\u53D1\u8005\u5DE5\u5177\u4E2D\u624B\u52A8\u70B9\u51FB\u201C\u7F16\u8BD1\u201D\uFF0C\u7B49\u9996\u5C4F\u51FA\u73B0\u540E\u91CD\u65B0\u8C03\u7528 wxgame_attach\uFF1B\u6216\u6539\u7528 wxgame_tap \u70B9\u51FB\u6E38\u620F\u5185\u91CD\u5F00\u6309\u94AE\u9A8C\u8BC1\u6062\u590D\u3002";
            }
            appendLifecycle({ event: "restart", ...r });
            return { content: [jsonText(r)] };
          }
          const st = await lifecycle.status(d);
          const lr = ensureLastRun("lifecycle");
          return { content: [jsonText({ ...st, recent: lr.run.lifecycle || [] })] };
        }
      },
      {
        name: "wxgame_invariants",
        description: "\u4E1A\u52A1\u4E0D\u53D8\u91CF\uFF1Aaction=set \u8BBE\u7F6E\u300C\u6BCF\u6B65\u90FD\u5FC5\u987B\u6210\u7ACB\u300D\u7684\u65AD\u8A00\u8868\u8FBE\u5F0F\uFF08\u8FD4\u56DE\u771F\u503C\u5373\u901A\u8FC7\uFF09\uFF0Cclear \u6E05\u9664\uFF0Ccheck \u7ACB\u5373\u6821\u9A8C\uFF0Cget \u5217\u51FA\u3002builtin \u5217\u51FA\u5185\u7F6E\u6A21\u677F\uFF08\u6570\u503C\u6709\u9650\u3001\u975E\u8D1F\u3001\u533A\u95F4\u3001\u6570\u7EC4\u957F\u5EA6\u4E0A\u9650\uFF09\uFF0C\u5E26 name + expr \u65F6\u6309\u6A21\u677F\u767B\u8BB0\uFF1Bmine \u5728\u6B63\u5E38\u8FD0\u884C\u4E2D\u91C7\u6837\u6570\u503C\u8DEF\u5F84\u5E76\u751F\u6210\u533A\u95F4\u5019\u9009\uFF1Bload \u6279\u91CF\u767B\u8BB0\u3002\u8BBE\u7F6E\u540E autoplay/explore/ci \u6BCF\u8F6E\u81EA\u52A8\u68C0\u67E5\uFF0C\u8FDD\u53CD\u8BB0\u5F55 invariant_violation\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["set", "clear", "check", "get", "mine", "load", "builtin"], description: "set | clear | check | get | mine | load | builtin\uFF0C\u9ED8\u8BA4 get" },
            name: { type: "string", description: "\u4E0D\u53D8\u91CF\u540D\u79F0" },
            expr: { type: "string", description: "\u5728\u6E38\u620F\u4E0A\u4E0B\u6587\u6C42\u503C\u7684\u8868\u8FBE\u5F0F\uFF0C\u771F\u503C\u8868\u793A\u6210\u7ACB" },
            message: { type: "string", description: "\u5931\u8D25\u65F6\u7684\u8BF4\u660E" },
            severity: { type: "string", enum: ["high", "medium", "low"], description: "high | medium | low\uFF0C\u9ED8\u8BA4 high" },
            exprs: { type: "array", items: { type: "string" }, description: "mine \u65F6\u91C7\u6837\u7684\u6839\u8868\u8FBE\u5F0F\uFF08\u8FD4\u56DE\u5BF9\u8C61\u6216\u6570\u7EC4\uFF09\uFF0C\u9ED8\u8BA4\u53D6\u6700\u8FD1\u4E00\u6B21\u63A2\u7D22\u7684\u72B6\u6001\u8868\u8FBE\u5F0F\u6216 GameGlobal.databus" },
            samples: { type: "number", description: "mine \u65F6\u7684\u91C7\u6837\u6B21\u6570\uFF0C\u9ED8\u8BA4 20" },
            intervalMs: { type: "number", description: "mine \u65F6\u7684\u91C7\u6837\u95F4\u9694\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 200" },
            depth: { type: "number", description: "mine \u65F6\u5BF9\u8C61\u5C55\u5F00\u5C42\u6570\uFF0C\u9ED8\u8BA4 3" },
            register: { type: "boolean", description: "mine \u65F6\u662F\u5426\u76F4\u63A5\u628A\u751F\u6210\u7684\u533A\u95F4\u767B\u8BB0\u4E3A\u4E0D\u53D8\u91CF\uFF0C\u9ED8\u8BA4 false\uFF08\u53EA\u8FD4\u56DE\u5019\u9009\uFF09" },
            min: { type: "number", description: "builtin=range \u7684\u4E0B\u754C" },
            max: { type: "number", description: "builtin=range \u7684\u4E0A\u754C / builtin=arrayMax \u7684\u957F\u5EA6\u4E0A\u9650" },
            items: { type: "array", items: { type: "object" }, description: "load \u65F6\u6279\u91CF\u767B\u8BB0\u7684\u4E0D\u53D8\u91CF [{name, expr, severity}]" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const engine = getInvariants();
          if (args.action === "builtin") {
            if (!args.name) return { content: [jsonText({ templates: Object.entries(BUILTIN).map(([name, t]) => ({ name, desc: t.desc })) })] };
            const item = engine.builtin(args.name, { expr: args.expr, message: args.message, severity: args.severity, min: args.min, max: args.max });
            return { content: [jsonText({ set: item, total: engine.list().length })] };
          }
          if (args.action === "mine") {
            const roots = Array.isArray(args.exprs) && args.exprs.length ? args.exprs.map(String) : [lastGameplay.stateExpr || "GameGlobal.databus"];
            const r = await engine.mineRanges(d, { exprs: roots, samples: args.samples, intervalMs: args.intervalMs, depth: args.depth });
            if (args.register === true) r.loaded = engine.load(r.items);
            return { content: [jsonText(r)] };
          }
          if (args.action === "load") {
            if (!Array.isArray(args.items)) throw new Error("load \u9700\u8981 items\uFF08[{name, expr, severity}]\uFF09");
            return { content: [jsonText(engine.load(args.items))] };
          }
          const action = args.action || "get";
          if (action === "set") {
            if (!args.name) throw new Error("set \u9700\u8981 name");
            const item = engine.set(args.name, args.expr || "true", { message: args.message, severity: args.severity });
            const lr = ensureLastRun("invariants");
            lr.run.invariants = engine.list();
            return { content: [jsonText({ set: item, total: engine.list().length })] };
          }
          if (action === "clear") {
            const r = engine.clear(args.name);
            const lr = ensureLastRun("invariants");
            lr.run.invariants = engine.list();
            return { content: [jsonText({ ...r, total: engine.list().length })] };
          }
          if (action === "check") {
            const r = await engine.check(d);
            const lr = ensureLastRun("invariants");
            lr.run.invariants = engine.list();
            if (r.violations.length) {
              mergeAnomalies(r.violations.map((v) => ({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "invariant_violation", brief: `${v.message}\uFF08${v.name}\uFF09`, expr: v.expr, severity: v.severity, error: v.error })));
            }
            return { content: [jsonText(r)] };
          }
          return { content: [jsonText({ items: engine.list(), total: engine.list().length })] };
        }
      },
      {
        name: "wxgame_checkpoint",
        description: "\u547D\u540D\u622A\u56FE\u68C0\u67E5\u70B9\uFF1Aaction=save \u4FDD\u5B58\u9EC4\u91D1\u57FA\u7EBF\uFF0Ccompare \u6309\u540D\u5B57\u5BF9\u6BD4\u5E76\u8F93\u51FA\u5DEE\u5F02\u6BD4\u4F8B\u4E0E\u5DEE\u5F02\u56FE\uFF0Clist \u5217\u51FA\u3002\u9002\u5408\u5173\u952E\u754C\u9762\u89C6\u89C9\u56DE\u5F52\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["save", "compare", "list"], description: "save | compare | list\uFF0C\u9ED8\u8BA4 list" },
            name: { type: "string", description: "\u68C0\u67E5\u70B9\u540D\u79F0" },
            threshold: { type: "number", description: "\u50CF\u7D20\u5DEE\u5F02\u9608\u503C\uFF0C\u9ED8\u8BA4 24" },
            ratioThreshold: { type: "number", description: "\u5141\u8BB8\u7684\u5DEE\u5F02\u6BD4\u4F8B\uFF0C\u9ED8\u8BA4 0.005" },
            limit: { type: "number", description: "list \u65F6\u6700\u591A\u8FD4\u56DE\u6761\u6570\uFF0C\u4E0D\u4F20\u5219\u8FD4\u56DE\u5168\u90E8" },
            offset: { type: "number", description: "list \u65F6\u8DF3\u8FC7\u7684\u6761\u6570\uFF0C\u9ED8\u8BA4 0" },
            clip: {
              type: "object",
              description: "\u53EF\u9009\u622A\u56FE\u533A\u57DF\uFF08\u6E38\u620F\u5750\u6807\uFF09",
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" }
              }
            }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "list";
          if (action === "save") {
            if (!args.name) throw new Error("save \u9700\u8981 name");
            const r = await checkpoint.save(d, args.name, { clip: args.clip });
            return { content: [jsonText(r)] };
          }
          if (action === "compare") {
            if (!args.name) throw new Error("compare \u9700\u8981 name");
            const r = await checkpoint.compare(d, args.name, {
              clip: args.clip,
              threshold: args.threshold,
              ratioThreshold: args.ratioThreshold
            });
            const lr = ensureLastRun("checkpoint");
            const list = Array.isArray(lr.run.checkpoints) ? lr.run.checkpoints : [];
            list.push({ name: r.name, passed: r.passed, diffRatio: r.diffRatio, diffFile: r.diffFile, baselineFile: r.baselineFile, at: (/* @__PURE__ */ new Date()).toISOString() });
            lr.run.checkpoints = list;
            if (!r.passed) {
              mergeAnomalies([{ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "checkpoint_mismatch", brief: `\u68C0\u67E5\u70B9 ${r.name} \u4E0D\u4E00\u81F4\uFF0C\u5DEE\u5F02\u6BD4\u4F8B ${r.diffRatio}`, diffFile: r.diffFile }]);
            }
            return { content: [jsonText(r)] };
          }
          const data = checkpoint.list(d);
          if (args.limit == null && args.offset == null) return { content: [jsonText(data)] };
          const offset = Math.max(0, Number(args.offset) || 0);
          const limit = args.limit == null ? data.items.length : Math.max(0, Number(args.limit));
          const items = data.items.slice(offset, offset + limit);
          return {
            content: [
              jsonText({
                ...data,
                total: data.count,
                offset,
                limit,
                hasMore: offset + items.length < data.count,
                items
              })
            ]
          };
        }
      },
      {
        name: "wxgame_emulate",
        description: "\u8BBE\u5907\u4E0E\u73AF\u5883\u6A21\u62DF\uFF1Aaction=apply \u5207\u6362\u89C6\u53E3\u4E0E DPR \u5E76\u91CD\u65B0\u6821\u51C6\u89E6\u63A7\uFF08\u5C3A\u5BF8\u540C\u6B65\u5230 wx.getSystemInfoSync / getWindowInfo / getSystemInfo\uFF09| device \u6A21\u62DF\u7535\u91CF/\u5B9A\u4F4D/\u7F51\u7EDC\u7C7B\u578B | info \u5217\u51FA\u9884\u8BBE | restore \u6062\u590D | safeArea \u8BFB\u53D6\u80F6\u56CA\u6309\u94AE/\u5B89\u5168\u533A\u5E76\u68C0\u67E5\u5143\u7D20\u662F\u5426\u88AB\u906E\u6321 | rotate \u8FD0\u884C\u4E2D\u6A2A\u7AD6\u5C4F\u4E92\u6362\u5E76\u89E6\u53D1 wx.onWindowResize\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["apply", "restore", "info", "safeArea", "rotate", "device"], description: "apply | restore | info | safeArea | rotate | device\uFF0C\u9ED8\u8BA4 info" },
            deviceKind: { type: "string", enum: ["battery", "location", "network"], description: "device\uFF1A\u6A21\u62DF\u7C7B\u578B\uFF0C\u5FC5\u586B" },
            level: { type: "number", description: "device=battery\uFF1A\u7535\u91CF 0-100\uFF0C\u9ED8\u8BA4 20" },
            charging: { type: "boolean", description: "device=battery\uFF1A\u662F\u5426\u5145\u7535\u4E2D\uFF0C\u9ED8\u8BA4 false" },
            latitude: { type: "number", description: "device=location\uFF1A\u7EAC\u5EA6\uFF0C\u9ED8\u8BA4 31.2304" },
            longitude: { type: "number", description: "device=location\uFF1A\u7ECF\u5EA6\uFF0C\u9ED8\u8BA4 121.4737" },
            accuracy: { type: "number", description: "device=location\uFF1A\u7CBE\u5EA6\uFF08\u7C73\uFF09\uFF0C\u9ED8\u8BA4 30" },
            speed: { type: "number", description: "device=location\uFF1A\u901F\u5EA6\uFF0C\u9ED8\u8BA4 0" },
            networkType: { type: "string", enum: ["wifi", "2g", "3g", "4g", "5g", "none", "unknown"], description: "device=network\uFF1A\u7F51\u7EDC\u7C7B\u578B\uFF0C\u9ED8\u8BA4 wifi" },
            preset: {
              type: "string",
              enum: [
                "iphone6",
                "iphone12",
                "iphone14promax",
                "pixel",
                "ipad",
                "small",
                "iphone12_landscape",
                "iphone14promax_landscape",
                "pixel_landscape",
                "ipad_landscape",
                "small_landscape"
              ],
              description: "apply/rotate\uFF1A\u9884\u8BBE\u540D\uFF0C\u542B *_landscape \u6A2A\u5C4F\u9884\u8BBE"
            },
            width: { type: "number", description: "apply\uFF1A\u89C6\u53E3\u5BBD\uFF08CSS \u50CF\u7D20\uFF09" },
            height: { type: "number", description: "apply\uFF1A\u89C6\u53E3\u9AD8\uFF08CSS \u50CF\u7D20\uFF09" },
            dpr: { type: "number", description: "apply\uFF1A\u8BBE\u5907\u50CF\u7D20\u6BD4" },
            mobile: { type: "boolean", description: "apply\uFF1A\u662F\u5426\u79FB\u52A8\u7AEF\u89C6\u53E3\uFF0C\u9ED8\u8BA4 true" },
            elements: {
              type: "array",
              description: 'safeArea\uFF1A\u8981\u68C0\u67E5\u7684 UI \u5143\u7D20\uFF08\u6E38\u620F\u5750\u6807\uFF09\uFF0C\u5982 [{name:"\u8BBE\u7F6E\u6309\u94AE", x:300, y:20, w:44, h:44}]',
              items: {
                type: "object",
                properties: { name: { type: "string" }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } }
              }
            },
            checkpoint: { type: "string", description: "rotate\uFF1A\u65CB\u8F6C\u540E\u4E0E\u8BE5\u68C0\u67E5\u70B9\u5BF9\u6BD4\uFF08\u53EF\u9009\uFF09" },
            settleMs: { type: "number", description: "rotate\uFF1A\u5207\u6362\u540E\u7B49\u5F85\u754C\u9762\u7A33\u5B9A\u7684\u65F6\u95F4\uFF08\u6BEB\u79D2\uFF09" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "info";
          if (action === "device") {
            if (!args.deviceKind) throw new Error("device \u9700\u8981 deviceKind\uFF08battery | location | network\uFF09");
            const specs = inject.deviceSpec(args.deviceKind, args);
            const wanted = new Set(specs.reduce((all, s) => all.concat(s.apis), []));
            const patched = [];
            const missing = [];
            for (const spec of specs) {
              const r = await inject.patchWxApis(d, spec);
              for (const name of r.patched || []) if (wanted.has(name) && !patched.includes(name)) patched.push(name);
              if (r.missing && r.missing.length) missing.push(...r.missing);
            }
            attachSection("inject", { device: { kind: args.deviceKind, patched } });
            return {
              content: [
                jsonText({
                  emulated: true,
                  kind: args.deviceKind,
                  patched,
                  missing,
                  hint: (missing.length ? "missing \u8868\u793A\u5F53\u524D\u57FA\u7840\u5E93\u6CA1\u6709\u8FD9\u4E9B API\uFF1B" : "") + '\u6E38\u620F\u91CD\u65B0\u8BFB\u53D6\u5BF9\u5E94\u63A5\u53E3\u65F6\u751F\u6548\uFF08\u5DF2\u7F13\u5B58\u7684\u65E7\u503C\u4E0D\u4F1A\u53D8\uFF09\uFF1B\u7528 wxgame_inject {action:"restore", scope:"wxApi"} \u8FD8\u539F'
                })
              ]
            };
          }
          if (action === "safeArea") {
            const r = await emulate.safeArea(d, { elements: args.elements });
            attachSection("safeArea", { ...r, anomalies: void 0 }, r.anomalies);
            return { content: [jsonText(r)] };
          }
          if (action === "rotate") {
            const r = await emulate.rotate(d, { preset: args.preset, checkpoint: args.checkpoint, settleMs: args.settleMs });
            attachSection("emulate", { ...r, anomalies: void 0 }, r.anomalies);
            return { content: [jsonText(r)] };
          }
          if (action === "apply") {
            const r = await emulate.apply(d, {
              preset: args.preset,
              width: args.width,
              height: args.height,
              dpr: args.dpr,
              mobile: args.mobile
            });
            attachSection("emulate", r, r.anomalies);
            return { content: [jsonText(r)] };
          }
          if (action === "restore") {
            const r = await emulate.restore(d);
            return { content: [jsonText(r)] };
          }
          return { content: [jsonText(emulate.info(d))] };
        }
      },
      {
        name: "wxgame_plan_behavior",
        description: "\u751F\u6210\u300A\u884C\u4E3A\u6D4B\u8BD5\u5B9E\u65BD\u65B9\u6848\u300B\uFF1A\u626B\u63CF\u88AB\u6D4B\u5DE5\u7A0B\u91CC\u7684\u5355\u5143\u6D4B\u8BD5\uFF0C\u7ED3\u5408\u5F53\u524D\u8FD0\u884C\u72B6\u6001\uFF0C\u4EA7\u51FA\u4E00\u4EFD\u542B\u53EF\u6267\u884C\u7528\u4F8B JSON \u7684 Markdown \u6587\u6863\u3002\u6587\u6863\u9700\u8981\u7528\u6237\u5BA1\u6838\u540E\u624D\u80FD\u6267\u884C\uFF08\u89C1 wxgame_run_behavior\uFF09\u3002\u5148 attach \u5E76\u8FDB\u5165\u8981\u6D4B\u7684\u9875\u9762\u518D\u8C03\u7528\u3002",
        inputSchema: {
          type: "object",
          properties: {
            projectRoot: { type: "string", description: "\u88AB\u6D4B\u5DE5\u7A0B\u6839\u76EE\u5F55\uFF08\u4E0E wxgame_attach \u7684 projectRoot \u4E00\u81F4\uFF09\uFF1B\u672A\u4F20\u65F6\u6CBF\u7528 attach \u65F6\u4F20\u5165\u7684\u503C" }
          }
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const project = args.projectRoot || d.projectRoot;
          if (!project) throw new Error("\u7F3A\u5C11\u5DE5\u7A0B\u76EE\u5F55\uFF1A\u8BF7\u5148\u4EE5 projectRoot \u53C2\u6570 wxgame_attach\uFF0C\u6216\u5728\u672C\u8C03\u7528\u91CC\u4F20\u5165 projectRoot");
          const tests = behavior.scanUnitTests(project);
          const L = await d.layout();
          const runtime = { gameW: L.gameW, gameH: L.gameH };
          const globals = await d.eval("JSON.stringify(Object.keys(GameGlobal).filter(function (k) { return !/^__/.test(k) }))").catch(() => "[]");
          let keys = [];
          try {
            keys = JSON.parse(globals);
          } catch (e) {
          }
          const STATE_KEYS = ["databus", "store", "state", "app", "gameState"];
          const key = STATE_KEYS.find((k) => keys.includes(k));
          Object.assign(runtime, { stateExpr: key ? `JSON.stringify(GameGlobal.${key})` : null, hasDatabus: key === "databus" });
          const planName = "plans/behavior-plan-" + stamp() + ".md";
          const { md, cases } = behavior.buildPlanMd({ project, tests, runtime, planFile: d.artifactPath(planName) });
          const planFile = d.saveArtifact(planName, Buffer.from(md, "utf8"));
          const ready = cases.filter((c) => !behavior.isDraft(c)).length;
          const out = {
            ok: true,
            file: planFile,
            projectRoot: project,
            unitTests: { files: tests.files.length, cases: tests.cases.length, active: tests.cases.filter((c) => !c.skipped).length },
            cases: { total: cases.length, ready, draft: cases.length - ready },
            runtime,
            note: "\u65B9\u6848\u5DF2\u751F\u6210\uFF0C\u9700\u8981\u7528\u6237\u5BA1\u6838\u3002\u628A\u65B9\u6848\u5185\u5BB9\uFF08\u7528\u4F8B\u6E05\u5355\u548C\u5F85\u8865\u5145\u9879\uFF09\u5C55\u793A\u7ED9\u7528\u6237\uFF1B\u7528\u6237\u786E\u8BA4\u6216\u8865\u5145\u540E\u8C03\u7528 wxgame_run_behavior {file, approved: true} \u6267\u884C\u3002\u672A\u83B7\u786E\u8BA4\u4E0D\u8981\u6267\u884C\u3002"
          };
          return { content: [jsonText(out)], isError: false };
        }
      },
      {
        name: "wxgame_run_behavior",
        description: "\u6309\u5BA1\u6838\u901A\u8FC7\u7684\u300A\u884C\u4E3A\u6D4B\u8BD5\u5B9E\u65BD\u65B9\u6848\u300B\u6267\u884C\u884C\u4E3A\u6D4B\u8BD5\u3002\u5FC5\u987B\u5148\u7531\u7528\u6237\u5BA1\u6838\u65B9\u6848\uFF0C\u518D\u5E26 approved: true \u8C03\u7528\uFF1B\u7528\u4F8B\u7684 steps \u5199\u6CD5\u4E0E wxgame_run \u76F8\u540C\u3002\u9010\u6761\u6267\u884C\u7528\u4F8B\uFF0C\u6BCF\u6761\u7528\u4F8B\u5931\u8D25\u5373\u505C\u6B62\u8BE5\u6761\u5E76\u7EE7\u7EED\u4E0B\u4E00\u6761\uFF0C\u8FD4\u56DE\u6BCF\u6761\u7528\u4F8B\u7684\u6B65\u9AA4\u7ED3\u679C\u3002",
        inputSchema: {
          type: "object",
          properties: {
            file: { type: "string", description: "\u65B9\u6848\u6587\u6863\u8DEF\u5F84\uFF08wxgame_plan_behavior \u8FD4\u56DE\u7684 file\uFF09" },
            approved: { type: "boolean", description: "\u7528\u6237\u5DF2\u5BA1\u6838\u901A\u8FC7\u65B9\u6848\u3002\u5FC5\u987B\u4E3A true \u624D\u4F1A\u6267\u884C" },
            only: { type: "array", items: { type: "string" }, description: "\u53EA\u6267\u884C\u6807\u9898\u5728\u6B64\u5217\u8868\u4E2D\u7684\u7528\u4F8B\uFF08\u53EF\u9009\uFF09" }
          },
          required: ["file", "approved"]
        },
        handler: async (args) => {
          if (args.approved !== true) throw new Error("\u672A\u83B7\u786E\u8BA4\uFF1A\u884C\u4E3A\u6D4B\u8BD5\u65B9\u6848\u9700\u8981\u7528\u6237\u5BA1\u6838\u901A\u8FC7\u540E\u624D\u80FD\u6267\u884C\u3002\u8BF7\u628A\u65B9\u6848\u5185\u5BB9\u7ED9\u7528\u6237\u786E\u8BA4\uFF0C\u786E\u8BA4\u540E\u5E26 approved: true \u91CD\u65B0\u8C03\u7528");
          const d = await ensureDriver();
          const file = resolvePath(args.file);
          const plan = behavior.parsePlan(file);
          const only = Array.isArray(args.only) && args.only.length ? new Set(args.only.map(String)) : null;
          const cases = plan.cases.map((c, i) => ({ ...c, n: i + 1 })).filter((c) => !only || only.has(c.title) || only.has(String(c.n)));
          if (!cases.length) throw new Error("\u65B9\u6848\u91CC\u6CA1\u6709\u7B26\u5408\u6761\u4EF6\u7684\u7528\u4F8B\uFF08only \u6CA1\u6709\u5339\u914D\u5230\u4EFB\u4F55\u7528\u4F8B\u6807\u9898\uFF09");
          const results = [];
          const t0 = Date.now();
          for (const c of cases) {
            if (behavior.isDraft(c)) {
              results.push({ n: c.n, title: c.title, status: "draft", reason: "\u6B65\u9AA4\u4E3A\u7A7A\uFF0C\u5F85\u8865\u5145" });
              continue;
            }
            process.stderr.write(`[behavior] #${c.n} ${c.title}
`);
            const res = await runSteps(d, c.steps, { captureOnFail: false, resolve: resolvePath, onLog: (line) => process.stderr.write(line + "\n") });
            results.push({ n: c.n, title: c.title, status: res.ok ? "passed" : "failed", steps: res.steps, executed: res.executed, failed: res.failed || null, results: res.results });
          }
          const passed = results.filter((r) => r.status === "passed").length;
          const failed = results.filter((r) => r.status === "failed").length;
          lastRun = {
            run: { at: (/* @__PURE__ */ new Date()).toISOString(), mode: "behavior", title: plan.name || null, durationMs: Date.now() - t0, steps: results.reduce((s, r) => s + (r.steps || 0), 0), executed: results.length, ok: failed === 0, failed: failed ? `${failed} \u6761\u7528\u4F8B\u5931\u8D25` : null, failShot: null, anomalyCount: 0, anomalyKinds: [] },
            anomalies: [],
            trace: [],
            coverage: null,
            perf: lastPerf,
            runResults: results.flatMap((r) => (r.results || []).map((s) => ({ ...s, case: r.title })))
          };
          const out = {
            ok: failed === 0,
            plan: file,
            cases: { total: results.length, passed, failed, draft: results.filter((r) => r.status === "draft").length },
            results,
            note: results.some((r) => r.status === "draft") ? "\u72B6\u6001\u4E3A draft \u7684\u7528\u4F8B\u6B65\u9AA4\u4E3A\u7A7A\uFF0C\u6267\u884C\u65F6\u5DF2\u8DF3\u8FC7\uFF1B\u9700\u8981\u8865\u9F50\u6B65\u9AA4\u540E\u91CD\u65B0\u6267\u884C\u3002" : void 0
          };
          return { content: [jsonText(out)], isError: failed > 0 };
        }
      },
      {
        name: "wxgame_compare_design",
        description: "\u8BBE\u8BA1\u56FE\u8FD8\u539F\u5EA6\u6D4B\u8BD5\uFF1A\u628A\u8BBE\u8BA1\u7A3F\u4E0E\u8FD0\u884C\u4E2D\u7684\u6E38\u620F\u753B\u9762\u6BD4\u5BF9\u3002design \u4F20 Pencil \u8BBE\u8BA1\u7A3F\uFF08.pen\uFF09\u65F6\uFF0C\u6309\u540D\u5B57\u628A\u8BBE\u8BA1\u56FE\u5C42\u5BF9\u5E94\u5230\u8FD0\u884C\u4E2D\u7684\u8282\u70B9\uFF0C\u9010\u5C42\u6BD4\u5BF9\u4F4D\u7F6E\u4E0E\u5C3A\u5BF8\uFF1Bdesign \u4F20\u56FE\u7247\uFF08PNG \u8DEF\u5F84\u6216 URL\uFF09\u65F6\uFF0C\u4E0E\u5F53\u524D\u622A\u56FE\u505A\u50CF\u7D20\u5DEE\u5F02\uFF08\u4EC5\u4F9B\u53C2\u8003\uFF09\u3002\u5148\u7528 wxgame_node_tree \u786E\u8BA4\u8282\u70B9\u540D\u4E0E\u8BBE\u8BA1\u56FE\u5C42\u540D\u4E00\u81F4\u3002",
        inputSchema: {
          type: "object",
          properties: {
            design: { type: "string", description: "\u8BBE\u8BA1\u7A3F\u6765\u6E90\uFF1A.pen \u6587\u4EF6\u7EDD\u5BF9\u8DEF\u5F84\u3001PNG \u56FE\u7247\u8DEF\u5F84\u6216\u53EF\u76F4\u63A5\u4E0B\u8F7D\u7684\u56FE\u7247\u5730\u5740\u3002\u6765\u6E90\u7531\u7528\u6237\u63D0\u4F9B" },
            frame: { type: "string", description: "\u8BBE\u8BA1\u7A3F\u91CC\u4F5C\u4E3A\u753B\u5E03\u7684\u6839\u56FE\u5C42 id \u6216\u540D\u79F0\uFF08.pen \u6709\u591A\u4E2A\u753B\u677F\u65F6\u4F7F\u7528\uFF09\uFF1B\u9ED8\u8BA4\u53D6\u7B2C\u4E00\u4E2A\u5E26\u5C3A\u5BF8\u7684\u56FE\u5C42" },
            tolerance: { type: "number", description: "\u4F4D\u7F6E\u4E0E\u5C3A\u5BF8\u5141\u8BB8\u7684\u504F\u5DEE\uFF08\u50CF\u7D20\uFF0C\u9ED8\u8BA4 2\uFF09" }
          },
          required: ["design"]
        },
        handler: async (args) => {
          if (!args.design) throw new Error(design.NO_DESIGN);
          const d = await ensureDriver();
          const des = await design.loadDesign(args.design);
          if (des.kind === "image") {
            const shot = await d.screenshot();
            const diff = design.imageDiff(des.image, shot);
            const out2 = { ok: !diff.error, design: { source: des.source, kind: "image" }, image: { diffRatio: diff.diffRatio, changedPixels: diff.changedPixels, compared: diff.compared, boundingBox: diff.boundingBox, error: diff.error, referenceOnly: true }, note: "\u56FE\u7247\u6BD4\u5BF9\u53EA\u4F5C\u53C2\u8003\uFF1A\u50CF\u7D20\u5DEE\u5F02\u53D7\u5B57\u4F53\u6E32\u67D3\u3001\u6A21\u62DF\u5668\u7F29\u653E\u548C\u52A8\u6001\u5185\u5BB9\u5F71\u54CD\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u8FD8\u539F\u5EA6\u7684\u7ED3\u8BBA\u3002" };
            return { content: [jsonText(out2)], isError: false };
          }
          const L = await d.layout();
          const tree = await nodes.fetchTree(d, { inject: true });
          const flat = nodes.flatten(tree.tree || tree, { includeInvisible: false });
          const scale = design.scaleOf(des.frame, L.gameW);
          const layers = design.comparable(des.layers);
          const { rows, unmatched, globalOffset } = design.compareGeometry(layers, design.matcher(flat), { scale, tolerance: args.tolerance });
          const passed = rows.filter((r) => r.ok).length;
          const out = {
            ok: rows.length > 0 && passed === rows.length,
            design: { source: des.source, kind: "pen", frame: des.frame },
            scale,
            rows,
            summary: { compared: rows.length, passed, failed: rows.length - passed, unmatchedLayers: unmatched },
            globalOffset,
            note: rows.length ? void 0 : "\u8BBE\u8BA1\u56FE\u5C42\u6CA1\u6709\u5BF9\u5E94\u5230\u4EFB\u4F55\u8FD0\u884C\u4E2D\u7684\u8282\u70B9\uFF1A\u8BF7\u786E\u8BA4\u6E38\u620F\u505C\u5728\u8BBE\u8BA1\u7A3F\u5BF9\u5E94\u7684\u753B\u9762\uFF0C\u5E76\u4E14\u8282\u70B9\u540D\u4E0E\u8BBE\u8BA1\u56FE\u5C42\u540D\u4E00\u81F4\uFF08\u7528 wxgame_node_tree \u67E5\u770B\uFF09\u3002"
          };
          return { content: [jsonText(out)], isError: false };
        }
      },
      {
        name: "wxgame_run",
        description: "\u6279\u91CF\u811A\u672C\uFF1A\u4E00\u6B21\u8C03\u7528\u6309\u987A\u5E8F\u6267\u884C\u591A\u6B65\u64CD\u4F5C\uFF08\u622A\u56FE/\u627E\u56FE/\u70B9\u51FB/\u62D6\u62FD/\u957F\u6309/\u7B49\u5F85/\u65AD\u8A00/\u53D6\u72B6\u6001\uFF09\uFF0C\u53EA\u56DE\u4F20\u6700\u7EC8\u7ED3\u679C\uFF0C\u662F\u7701 token \u7684\u9996\u9009\u65B9\u5F0F\u3002\u6B65\u9AA4\u5931\u8D25\u5373\u505C\u6B62\u5E76\u81EA\u52A8\u622A\u56FE\u7559\u8BC1\uFF08\u539F\u56FE\u843D\u76D8\uFF0C\u7F29\u653E\u56FE\u5185\u8054\uFF09\u3002",
        inputSchema: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              description: "\u6B65\u9AA4\u5217\u8868\uFF0C\u6309\u987A\u5E8F\u6267\u884C\uFF1B\u5750\u6807\u53EF\u5F15\u7528\u4E4B\u524D\u7528 as \u4FDD\u5B58\u7684\u53D8\u91CF",
              items: {
                type: "object",
                properties: {
                  type: {
                    type: "string",
                    enum: ["screenshot", "findImage", "tap", "longPress", "drag", "waitFor", "assert", "state", "eval", "sleep", "nodeFind", "nodeTap", "assertNode"],
                    description: "screenshot | findImage | tap | longPress | drag | waitFor | assert | state | eval | sleep | nodeFind | nodeTap | assertNode"
                  },
                  as: { type: "string", description: '\u628A\u672C\u6B65\u7ED3\u679C\u5B58\u4E3A\u53D8\u91CF\uFF0C\u4F9B\u540E\u7EED\u6B65\u9AA4\u5F15\u7528\uFF08\u5982\u627E\u56FE\u7ED3\u679C "btn"\uFF09' },
                  onFail: { type: "string", enum: ["stop", "continue", "skip"], description: "\u5931\u8D25\u5904\u7406\uFF1Astop \u505C\u6B62\uFF08\u9ED8\u8BA4\uFF09| continue \u7EE7\u7EED | skip \u8DF3\u8FC7\u540E\u7EED N \u6B65\uFF08\u89C1 skip\uFF09" },
                  skip: { type: "number", description: "onFail=skip \u65F6\u8DF3\u8FC7\u7684\u6B65\u6570\uFF0C\u9ED8\u8BA4 1" },
                  settleMs: { type: "number", description: "\u672C\u6B65\u6210\u529F\u540E\u7B49\u5F85\u7684\u6BEB\u79D2\u6570" },
                  template: { type: "string", description: "findImage\uFF1A\u6A21\u677F\u56FE\u7247\u8DEF\u5F84\uFF08\u4E4B\u524D\u622A\u56FE save \u7684\u6587\u4EF6\u53EF\u76F4\u63A5\u7528\uFF09" },
                  clip: {
                    type: "object",
                    description: "findImage\uFF1A\u4ECE\u5F53\u524D\u753B\u9762\u88C1\u526A\u4F5C\u4E3A\u6A21\u677F\uFF1Bscreenshot\uFF1A\u53EA\u622A\u53D6\u8BE5\u533A\u57DF\uFF08\u6E38\u620F\u5750\u6807\uFF09",
                    properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }
                  },
                  threshold: { type: "number", description: "findImage\uFF1A\u5339\u914D\u9608\u503C\uFF0C\u9ED8\u8BA4 0.9" },
                  scales: { type: "array", items: { type: "number" }, description: "findImage\uFF1A\u591A\u5C3A\u5EA6\u5339\u914D\uFF0C\u5982 [0.8,1,1.25]" },
                  save: { type: "string", description: "screenshot\uFF1A\u4FDD\u5B58\u6587\u4EF6\u540D\uFF08\u76F8\u5BF9 artifacts\uFF09" },
                  inline: { type: "boolean", description: "screenshot\uFF1A\u662F\u5426\u5185\u8054\u8BE5\u622A\u56FE\uFF0C\u9ED8\u8BA4 false\uFF08\u53EA\u56DE\u8DEF\u5F84\uFF09" },
                  scale: { type: "number", description: "screenshot\uFF1A\u5185\u8054\u65F6\u7684\u7F29\u653E\u6BD4\u4F8B\uFF0C\u9ED8\u8BA4 1" },
                  x: { type: "number", description: "tap/longPress\uFF1AX \u5750\u6807\uFF08\u6E38\u620F\u5750\u6807\uFF09" },
                  y: { type: "number", description: "tap/longPress\uFF1AY \u5750\u6807\uFF08\u6E38\u620F\u5750\u6807\uFF09" },
                  use: { type: "string", description: 'tap/longPress\uFF1A\u4F7F\u7528\u67D0\u53D8\u91CF\u7684\u5750\u6807\uFF08\u53D6 centerX/centerY \u6216 x/y\uFF09\uFF0C\u5982 "btn"' },
                  dx: { type: "number", description: "tap\uFF1A\u4F7F\u7528\u53D8\u91CF\u5750\u6807\u65F6 X \u7684\u504F\u79FB" },
                  dy: { type: "number", description: "tap\uFF1A\u4F7F\u7528\u53D8\u91CF\u5750\u6807\u65F6 Y \u7684\u504F\u79FB" },
                  holdMs: { type: "number", description: "longPress\uFF1A\u6309\u538B\u65F6\u957F\uFF0C\u9ED8\u8BA4 800" },
                  fromX: { type: "number", description: "drag\uFF1A\u8D77\u70B9 X" },
                  fromY: { type: "number", description: "drag\uFF1A\u8D77\u70B9 Y" },
                  toX: { type: "number", description: "drag\uFF1A\u7EC8\u70B9 X" },
                  toY: { type: "number", description: "drag\uFF1A\u7EC8\u70B9 Y" },
                  fromUse: { type: "string", description: "drag\uFF1A\u8D77\u70B9\u4F7F\u7528\u53D8\u91CF\u5750\u6807" },
                  toUse: { type: "string", description: "drag\uFF1A\u7EC8\u70B9\u4F7F\u7528\u53D8\u91CF\u5750\u6807" },
                  expr: { type: "string", description: "waitFor/assert/eval\uFF1A\u5728\u6E38\u620F\u4E0A\u4E0B\u6587\u6C42\u503C\u7684\u8868\u8FBE\u5F0F\uFF1Bassert \u8981\u6C42\u8FD4\u56DE true" },
                  timeoutMs: { type: "number", description: "waitFor\uFF1A\u8D85\u65F6\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 5000" },
                  message: { type: "string", description: "assert/assertNode\uFF1A\u5931\u8D25\u65F6\u7684\u8BF4\u660E" },
                  name: { type: "string", description: "nodeFind/nodeTap/assertNode\uFF1A\u8282\u70B9\u540D\uFF08\u5305\u542B\u5339\u914D\uFF09" },
                  path: { type: "string", description: "nodeFind/nodeTap/assertNode\uFF1A\u8282\u70B9\u8DEF\u5F84\uFF08node_find \u8FD4\u56DE\u7684 path\uFF09" },
                  nodeType: { type: "string", description: "nodeFind/assertNode\uFF1A\u8282\u70B9\u8BED\u4E49\u7C7B\u578B\uFF08button/label/sprite\u2026\uFF09" },
                  index: { type: "number", description: "nodeTap\uFF1A\u591A\u5339\u914D\u65F6\u7684\u5E8F\u53F7\uFF080 \u8D77\uFF09" },
                  force: { type: "boolean", description: "nodeTap\uFF1Aresponsible=false \u65F6\u5F3A\u5236\u70B9\u51FB" },
                  minCount: { type: "number", description: "assertNode\uFF1A\u6700\u5C11\u5339\u914D\u6570\uFF0C\u9ED8\u8BA4 1" },
                  ms: { type: "number", description: "sleep\uFF1A\u7B49\u5F85\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 500" }
                },
                required: ["type"]
              }
            },
            captureOnFail: { type: "boolean", description: "\u5931\u8D25\u65F6\u662F\u5426\u622A\u56FE\u7559\u8BC1\uFF0C\u9ED8\u8BA4 true" },
            title: { type: "string", description: "\u7528\u4F8B\u6807\u9898\uFF0C\u5199\u8FDB\u8FD0\u884C\u8BB0\u5F55\u4E0E\u540E\u7EED wxgame_report" },
            ...SCREENCAST_PARAMS
          },
          required: ["steps"]
        },
        handler: async (args) => {
          const d = await ensureDriver();
          const res = await screencast.wrap(
            d,
            args,
            () => runSteps(d, args.steps, { captureOnFail: args.captureOnFail, resolve: resolvePath, onLog: (line) => process.stderr.write(line + "\n") })
          );
          const { failInline, ...out } = res;
          const anomalies = tracer && tracer.all ? tracer.all() : [];
          lastRun = {
            run: {
              at: (/* @__PURE__ */ new Date()).toISOString(),
              mode: "run",
              title: args.title || null,
              durationMs: res.durationMs,
              steps: res.steps,
              executed: res.executed,
              ok: res.ok,
              failed: res.failed || null,
              failShot: res.failShot || null,
              anomalies,
              anomalyCount: anomalies.length,
              anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
              performance: null
            },
            anomalies,
            trace: anomalies,
            coverage: null,
            perf: lastPerf,
            runResults: res.results || []
          };
          const content = [jsonText(out)];
          if (failInline) content.push({ type: "image", data: failInline.toString("base64"), mimeType: "image/png" });
          if (res.screencast) {
            content.push(...screencastImages(res, res.ok ? 0 : inlineKeyframeCount(args, { screencast: res.screencast, anomalyCount: 1 })));
          }
          return { content, isError: !res.ok };
        }
      },
      {
        name: "wxgame_inject",
        description: "\u6545\u969C\u6CE8\u5165\u4E0E\u73AF\u5883\u6C99\u7BB1\uFF08\u4E0D\u6539\u6E38\u620F\u6E90\u7801\uFF0C\u53EF\u8FD8\u539F\uFF09\u3002action=wxApi \u8BA9\u6307\u5B9A wx API \u5931\u8D25/\u6210\u529F/\u629B\u9519/\u6302\u8D77 | sandbox \u6C99\u7BB1\u5316\u652F\u4ED8/\u5E7F\u544A/\u5206\u4EAB/\u767B\u5F55\uFF08\u4E0D\u4EA7\u751F\u771F\u5B9E\u6263\u8D39\u4E0E\u5524\u8D77\uFF09| calls \u67E5\u770B\u88AB\u62E6\u622A\u7684\u8C03\u7528\u4E0E\u5165\u53C2 | clock \u65F6\u949F\u5FEB\u8FDB | storage \u5B58\u6863\u6CE8\u5165/\u635F\u574F/\u5907\u4EFD\u8FD8\u539F | leak \u76D1\u542C\u5668\u4E0E\u5B9A\u65F6\u5668\u6CC4\u6F0F\u8BA1\u6570 | status \u5F53\u524D\u6CE8\u5165\u72B6\u6001 | restore \u8FD8\u539F\u3002",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["wxApi", "sandbox", "calls", "clock", "storage", "leak", "status", "restore"],
              description: "wxApi | sandbox | calls | clock | storage | leak | status | restore"
            },
            apis: { type: "array", items: { type: "string" }, description: 'wxApi\uFF1A\u8981\u66FF\u6362\u7684 API \u540D\uFF0C\u5982 ["login","getStorage"]' },
            mode: { type: "string", enum: ["fail", "success", "throw", "hang"], description: "wxApi\uFF1Afail \u56DE\u8C03\u5931\u8D25\uFF08\u9ED8\u8BA4\uFF09| success \u56DE\u8C03\u6210\u529F | throw \u540C\u6B65\u629B\u9519 | hang \u6C38\u4E0D\u56DE\u8C03" },
            errorMessage: { type: "string", description: "wxApi\uFF1A\u5931\u8D25\u65F6\u7684 errMsg / Error \u4FE1\u606F" },
            delayMs: { type: "number", description: "wxApi\uFF1A\u56DE\u8C03\u5EF6\u8FDF\u6BEB\u79D2\uFF0C\u9ED8\u8BA4 0\uFF08\u7ACB\u5373\uFF09" },
            kind: { type: "string", enum: ["pay", "ad", "share", "login", "all"], description: "sandbox\uFF1A\u6C99\u7BB1\u7C7B\u522B\uFF0C\u9ED8\u8BA4 all" },
            result: { type: "string", enum: ["success", "fail", "cancel"], description: "sandbox\uFF1A\u6A21\u62DF\u7ED3\u679C\uFF0C\u9ED8\u8BA4 success" },
            api: { type: "string", description: "calls\uFF1A\u53EA\u770B\u67D0\u4E2A API \u7684\u8C03\u7528" },
            clear: { type: "boolean", description: "calls\uFF1A\u67E5\u770B\u540E\u662F\u5426\u6E05\u7A7A\u5DF2\u8BB0\u5F55\u7684\u8C03\u7528" },
            rate: { type: "number", description: "clock\uFF1A\u65F6\u95F4\u500D\u7387\uFF0860 \u8868\u793A 1 \u79D2\u6A21\u62DF 1 \u5206\u949F\uFF09\uFF0C1 \u8FD8\u539F" },
            storageMode: { type: "string", enum: ["backup", "set", "corrupt", "restore", "get", "clear", "matrix"], description: "storage\uFF1Abackup \u5907\u4EFD | set \u5199\u5165 | corrupt \u635F\u574F | restore \u8FD8\u539F\u5907\u4EFD\uFF08file \u6307\u5B9A\u5907\u4EFD\u6587\u4EF6\uFF0C\u4E0D\u4F20\u53D6\u6700\u65B0\u5907\u4EFD\uFF09| get \u8BFB\u53D6 | clear \u6E05\u7A7A | matrix \u5B58\u6863\u77E9\u9635" },
            file: { type: "string", description: "storage restore\uFF1A\u5907\u4EFD\u6587\u4EF6\u8DEF\u5F84\uFF0C\u4E0D\u4F20\u5219\u7528\u6700\u8FD1\u4E00\u6B21\u5907\u4EFD" },
            saves: { type: "array", items: { type: "object" }, description: "storage matrix\uFF1A\u8981\u9010\u4E2A\u9A8C\u8BC1\u7684\u5B58\u6863 [{name, data}]\uFF0C\u6216 {name, clear:true} \u7A7A\u5B58\u6863\u3001{name, corrupt:true} \u635F\u574F\u7684\u5B58\u6863\uFF1B\u4E0D\u4F20\u9ED8\u8BA4\u9A8C\u8BC1\u7A7A\u5B58\u6863\u4E0E\u635F\u574F\u7684\u5B58\u6863" },
            each: { type: "array", items: { type: "object" }, description: "storage matrix\uFF1A\u6BCF\u4EFD\u5B58\u6863\u542F\u52A8\u540E\u6267\u884C\u7684 wxgame_run \u6B65\u9AA4\uFF08\u5982 eval + assert\uFF09\uFF0C\u4E0D\u4F20\u5219\u53EA\u68C0\u67E5\u80FD\u5426\u6B63\u5E38\u542F\u52A8" },
            reload: { type: "boolean", description: "storage matrix\uFF1A\u5199\u5165\u5B58\u6863\u540E\u662F\u5426\u91CD\u542F\u6E38\u620F\uFF08\u901A\u8FC7\u5F00\u53D1\u8005\u5DE5\u5177\u5173\u95ED\u5E76\u91CD\u65B0\u6253\u5F00\u5DE5\u7A0B\uFF0C\u7EA6 45 \u79D2\u4E00\u4EFD\uFF09\u3002false \u5219\u53EA\u5199\u5165\u4E0D\u91CD\u542F\uFF0C\u9ED8\u8BA4 true" },
            data: { type: "object", additionalProperties: true, description: "storage set\uFF1A\u8981\u5199\u5165\u7684\u952E\u503C\uFF08\u5982\u65E7\u7248\u672C\u5B58\u6863\u7ED3\u6784\uFF09" },
            key: { type: "string", description: "storage corrupt\uFF1A\u8981\u635F\u574F\u7684\u952E\uFF0C\u4E0D\u4F20\u5219\u5904\u7406\u5168\u90E8\u952E" },
            value: { description: "storage corrupt\uFF1A\u6307\u5B9A\u7684\u635F\u574F\u503C\uFF1B\u4E0D\u4F20\u5219\u6309\u539F\u503C\u505A\u622A\u65AD/\u7C7B\u578B\u9519\u4E71" },
            leakMode: { type: "string", enum: ["start", "read", "stop"], description: "leak\uFF1Astart \u5B89\u88C5\u8BA1\u6570\u5E76\u8FD4\u56DE\u57FA\u7EBF | read \u8BFB\u53D6\u5F53\u524D\u8BA1\u6570 | stop \u8BFB\u53D6\u5E76\u8FD8\u539F\uFF0C\u9ED8\u8BA4 start" },
            scope: { type: "string", enum: ["wxApi", "clock", "leak", "all"], description: "restore\uFF1A\u8FD8\u539F\u8303\u56F4\uFF0C\u9ED8\u8BA4 all" }
          }
        },
        outputSchema: SCHEMA_OBJ,
        handler: async (args) => {
          const d = await ensureDriver();
          const action = args.action || "status";
          const reloadHint = '\u6CE8\u5165\u5728\u9875\u9762\u91CD\u8F7D\u540E\u81EA\u7136\u5931\u6548\uFF1B\u9700\u8981\u9A8C\u8BC1\u542F\u52A8/\u52A0\u8F7D\u8DEF\u5F84\u65F6\u53EF\u5148 wxgame_preflight {action:"startup"}';
          if (action === "wxApi") {
            if (!Array.isArray(args.apis) || !args.apis.length) throw new Error('wxApi \u9700\u8981 apis \u53C2\u6570\uFF0C\u5982 ["login","requestPayment"]');
            const r = await inject.patchWxApis(d, { apis: args.apis, mode: args.mode || "fail", errorMessage: args.errorMessage, delayMs: args.delayMs || 0 });
            attachSection("inject", { wxApi: { apis: r.patched, mode: args.mode || "fail" } });
            return {
              content: [
                jsonText({
                  injected: true,
                  ...r,
                  hint: r.missing && r.missing.length ? "missing \u8868\u793A\u5F53\u524D\u57FA\u7840\u5E93\u6CA1\u6709\u8FD9\u4E9B API\uFF08\u540D\u79F0\u9700\u4E0E wx.xxx \u5B8C\u5168\u4E00\u81F4\uFF09" : '\u89E6\u53D1\u5BF9\u5E94\u64CD\u4F5C\u540E\u7528 {action:"calls"} \u67E5\u770B\u88AB\u62E6\u622A\u7684\u8C03\u7528\uFF1B\u7528 {action:"restore"} \u8FD8\u539F'
                })
              ]
            };
          }
          if (action === "sandbox") {
            const kind = args.kind || "all";
            const result = args.result || "success";
            const spec = inject.sandboxSpec(kind, result);
            const r = await inject.patchWxApis(d, spec);
            attachSection("inject", { sandbox: { kind, result, apis: r.patched } });
            return { content: [jsonText({ sandboxed: true, kind, result, apis: spec.apis, ...r, hint: '\u89E6\u53D1\u652F\u4ED8/\u5E7F\u544A/\u5206\u4EAB\u540E\u7528 {action:"calls"} \u6838\u5BF9\u5165\u53C2\uFF08errMsg \u542B sandbox \u6807\u8BB0\uFF09' })] };
          }
          if (action === "calls") {
            const r = await inject.listCalls(d, { api: args.api });
            if (args.clear) await inject.clearCalls(d);
            return { content: [jsonText(r)] };
          }
          if (action === "clock") {
            if (args.rate != null && Number(args.rate) <= 1) {
              const r2 = await inject.restoreClock(d);
              return { content: [jsonText({ fastForward: false, ...r2 })] };
            }
            const r = await inject.setClock(d, args.rate);
            if (!r.ok) throw new Error("\u65F6\u949F\u6CE8\u5165\u5931\u8D25: " + (r.reason || "\u672A\u77E5\u539F\u56E0"));
            return {
              content: [
                jsonText({
                  fastForward: true,
                  rate: r.rate,
                  failed: r.failed,
                  ...await inject.clockStatus(d),
                  hint: r.failed && r.failed.length ? "failed \u4E2D\u7684\u5168\u5C40\u5BF9\u8C61\u4E0D\u53EF\u5199\uFF0C\u76F8\u5173\u65F6\u949F\u672A\u88AB\u66FF\u6362" : "\u5B9A\u65F6\u5668\u3001Date \u4E0E\u5E27\u65F6\u95F4\u6233\u5DF2\u6309\u500D\u7387\u52A0\u901F\uFF1B\u6E32\u67D3\u63A2\u9488\u7684 FPS \u8BFB\u6570\u5728\u5FEB\u8FDB\u671F\u95F4\u4E0D\u53EF\u4FE1"
                })
              ]
            };
          }
          if (action === "storage") {
            const mode = args.storageMode || "get";
            if (mode === "matrix") {
              const r2 = await archive.storageMatrix(
                {
                  backup: () => inject.storageOp(d, { mode: "backup" }, { artifactsDir: d.artifactsDir }),
                  reset: () => inject.storageOp(d, { mode: "restore" }, { artifactsDir: d.artifactsDir }),
                  apply: (save) => inject.storageOp(d, { mode: save.clear ? "clear" : save.corrupt ? "corrupt" : "set", data: save.data, key: save.key, value: save.value }),
                  // 重启 = 让开发者工具重新打开工程（约 10-20 秒），再等游戏代码启动完成。
                  // 重新打开后本工程的渲染页要过一会儿才出现；附着只认本工程的渲染页，出现之前重试
                  restart: async () => {
                    await archive.devtoolsRestart(d.projectRoot, d.port);
                    let lastError = null;
                    for (let waited = 0; waited < 6e4; waited += 2e3) {
                      await sleep(2e3);
                      try {
                        await d.attach({ calibrate: false, projectRoot: d.projectRoot });
                        lastError = null;
                        break;
                      } catch (e) {
                        lastError = e;
                      }
                    }
                    if (lastError) throw lastError;
                    await d.waitForExpr('typeof GameGlobal !== "undefined" && !!(GameGlobal.canvas || (typeof canvas !== "undefined" && canvas))', { timeout: 6e4, reprobe: true });
                    await sleep(1500);
                  },
                  anomalies: async (fn) => {
                    const t = new Tracer(d, { captureCdp: true });
                    await t.start().catch(() => null);
                    try {
                      await fn();
                    } finally {
                      await t.stop().catch(() => null);
                    }
                    return t.all().filter((a) => !/\/apihelper\//.test(a.raw && a.raw.url || a.url || ""));
                  },
                  run: (steps) => runSteps(d, steps, { captureOnFail: true, resolve: resolvePath }),
                  shot: async (name, index) => {
                    const file = `shots/storage-matrix-${stamp()}-${index}.png`;
                    await d.screenshot({ file });
                    return path.join(d.artifactsDir, file);
                  }
                },
                { saves: args.saves, each: args.each, reload: args.reload }
              );
              attachSection("storageMatrix", { ...r2, saves: r2.saves.map((s) => ({ ...s, anomalies: void 0 })) }, r2.saves.flatMap((s) => s.anomalies || []));
              return { content: [jsonText({ ...r2, hint: "\u6BCF\u4EFD\u5B58\u6863\u542F\u52A8\u540E\u90FD\u68C0\u67E5\u4E86\u8FD0\u884C\u65F6\u5F02\u5E38\u4E0E\u68C0\u67E5\u6B65\u9AA4\uFF1B\u7ED3\u675F\u65F6\u5DF2\u8FD8\u539F\u5230\u8FD0\u884C\u524D\u7684\u5B58\u6863" })] };
            }
            const r = await inject.storageOp(d, { mode, data: args.data, key: args.key, value: args.value, file: args.file }, { artifactsDir: d.artifactsDir });
            if (!r.ok) throw new Error("\u5B58\u50A8\u64CD\u4F5C\u5931\u8D25: " + (r.error || r.reason || "\u672A\u77E5\u539F\u56E0"));
            return {
              content: [
                jsonText({
                  ...r,
                  // backup 的完整数据已在备份文件里，不重复回传；get 正常返回 data
                  ...mode === "backup" && r.data ? { data: void 0, keys: Object.keys(r.data).length } : {},
                  hint: mode === "set" || mode === "corrupt" ? "\u5B58\u6863\u5DF2\u6539\u5199\uFF0C\u91CD\u8F7D\u540E\u751F\u6548\uFF1B" + reloadHint + "\uFF0C\u518D\u7528 wxgame_trace \u68C0\u67E5\u662F\u5426\u5D29\u6E83" : null
                })
              ]
            };
          }
          if (action === "leak") {
            const m = args.leakMode || "start";
            if (m === "read") return { content: [jsonText(await inject.readLeakCounters(d))] };
            if (m === "stop") {
              const counters = await inject.readLeakCounters(d);
              return { content: [jsonText({ counters, ...await inject.restoreLeakCounters(d) })] };
            }
            return { content: [jsonText({ ...await inject.installLeakCounters(d), ...await inject.readLeakCounters(d) })] };
          }
          if (action === "restore") {
            const scope = args.scope || "all";
            const out = { restored: true };
            if (scope === "all" || scope === "wxApi") out.wxApi = await inject.restoreWxApis(d).catch((e) => ({ ok: false, error: e.message }));
            if (scope === "all" || scope === "clock") out.clock = await inject.restoreClock(d).catch((e) => ({ ok: false, error: e.message }));
            if (scope === "all" || scope === "leak") out.leak = await inject.restoreLeakCounters(d).catch((e) => ({ ok: false, error: e.message }));
            return { content: [jsonText(out)] };
          }
          const clock = await inject.clockStatus(d);
          const leak = await inject.readLeakCounters(d);
          return { content: [jsonText({ clock, leak, sandbox: lastRun && lastRun.run && lastRun.run.inject || null })] };
        }
      }
    ];
    var TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
    var ANNOTATIONS = {
      wxgame_attach: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_layout: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_node_tree: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_calibrate: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_node_find: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_node_tap: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_node_hittest: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_find_image: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_stitch: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_tap: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_drag: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_state: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_eval: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_wait_for: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_assert: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_install_probe: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_autoplay: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_trace: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_coverage: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_explore: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_replay: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_visual_check: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_analyze: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_visual_ai: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_perf: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_ci: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_preflight: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_network: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_fuzz: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_soak: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_lifecycle: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_invariants: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      wxgame_state_graph: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      wxgame_checkpoint: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_emulate: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_run: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      wxgame_inject: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    };
    function normalizeResult(tool, result) {
      if (!result || !tool.outputSchema) return result;
      if (!result.structuredContent && Array.isArray(result.content) && result.content.length === 1 && result.content[0] && result.content[0].type === "text") {
        let parsed;
        try {
          parsed = JSON.parse(result.content[0].text);
        } catch (e) {
          return result;
        }
        if (!parsed || typeof parsed !== "object") return result;
        result = { ...result, structuredContent: parsed };
      }
      if (!result.structuredContent) return result;
      if (process.env.MINIGAME_TOOL_TEXT !== "0") return result;
      const images = (result.content || []).filter((c) => c && c.type !== "text");
      const out = { content: images, structuredContent: result.structuredContent };
      if (result.isError) out.isError = true;
      return out;
    }
    function validateArgs(tool, args) {
      const schema = tool.inputSchema || {};
      const errors = [];
      for (const key of schema.required || []) {
        if (args[key] === void 0 || args[key] === null) errors.push("\u7F3A\u5C11\u5FC5\u586B\u53C2\u6570: " + key);
      }
      for (const [key, prop] of Object.entries(schema.properties || {})) {
        const v = args[key];
        if (v === void 0 || !prop || !Array.isArray(prop.enum)) continue;
        if (!prop.enum.includes(v)) {
          errors.push(key + " \u53D6\u503C\u975E\u6CD5: " + JSON.stringify(v) + "\uFF08\u53EF\u9009 " + prop.enum.join(" | ") + "\uFF09");
        }
      }
      return errors;
    }
    function hintForError(message) {
      const msg = String(message || "");
      if (/小游戏渲染页|CDP 端口|WebSocket|9222/.test(msg)) {
        return "\u8BF7\u5728\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u4E2D\u5F00\u542F\u670D\u52A1\u7AEF\u53E3 9222 \u5E76\u6253\u5F00\u5C0F\u6E38\u620F\u5DE5\u7A0B\uFF0C\u786E\u8BA4 gamePage.html \u5DF2\u52A0\u8F7D\u3002";
      }
      if (/等待游戏上下文|GameGlobal/.test(msg)) {
        return "\u6E38\u620F\u4E0A\u4E0B\u6587\u672A\u5C31\u7EEA\uFF1A\u5148\u5728\u5F00\u53D1\u8005\u5DE5\u5177\u70B9\u51FB\u201C\u7F16\u8BD1\u201D\uFF0C\u7B49\u9996\u5C4F\u51FA\u73B0\u540E\u91CD\u8BD5\uFF1B\u521A\u521A reload \u8FC7\u8BF7\u91CD\u65B0\u8C03\u7528 wxgame_attach\u3002";
      }
      if (/驱动层未连接|未连接/.test(msg)) return "\u5148\u8C03\u7528 wxgame_attach \u5EFA\u7ACB\u8FDE\u63A5\u3002";
      if (/找不到文件|ENOENT/.test(msg)) return "\u76F8\u5BF9\u8DEF\u5F84\u4F1A\u4F9D\u6B21\u5C1D\u8BD5\u5F53\u524D\u76EE\u5F55\u4E0E\u5DE5\u5177\u76EE\u5F55\uFF0C\u8BF7\u786E\u8BA4\u6587\u4EF6\u5B58\u5728\u6216\u6539\u7528\u7EDD\u5BF9\u8DEF\u5F84\u3002";
      if (/不允许写入绝对路径/.test(msg)) return "\u5199\u5165\u53EA\u5141\u8BB8\u843D\u5728 artifacts \u76EE\u5F55\u5185\uFF1A\u6539\u7528\u76F8\u5BF9\u6587\u4EF6\u540D\uFF0C\u6216\u5728 MCP \u914D\u7F6E\u91CC\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF MINIGAME_ALLOW_ABS_PATH=1 \u663E\u5F0F\u5F00\u542F\u7EDD\u5BF9\u8DEF\u5F84\u3002";
      if (/不能包含 \.\./.test(msg)) return "\u6587\u4EF6\u540D\u4E0D\u80FD\u5305\u542B ..\uFF0C\u8BF7\u4F7F\u7528 artifacts \u76EE\u5F55\u4EE5\u5185\u7684\u76F8\u5BF9\u8DEF\u5F84\u3002";
      if (/urlPattern 不是合法正则/.test(msg)) return 'urlPattern \u6309\u6B63\u5219\u4E66\u5199\uFF0C\u7279\u6B8A\u5B57\u7B26\u9700\u8981\u8F6C\u4E49\uFF0C\u4F8B\u5982 "\\.png(\\?|$)"\u3002';
      if (/没有可用的存储备份/.test(msg)) return '\u5148\u6267\u884C wxgame_inject {action:"storage", storageMode:"backup"}\u3002';
      if (/缺少必填参数: steps/.test(msg)) return "steps \u81F3\u5C11\u8981\u6709\u4E00\u6B65\uFF0C\u6BCF\u6B65\u5FC5\u987B\u6709 type\uFF1B\u53EF\u53C2\u8003 tools/list \u91CC wxgame_run \u7684\u53C2\u6570\u8BF4\u660E\u3002";
      if (/检查点不存在/.test(msg)) return '\u5148\u7528 wxgame_checkpoint {action:"save", name:"..."} \u521B\u5EFA\u57FA\u7EBF\u3002';
      if (/尚未启动覆盖率/.test(msg)) return '\u5148\u8C03\u7528 wxgame_coverage {action:"start"}\u3002';
      if (/还没有运行记录|还没有性能数据/.test(msg)) return "\u5148\u6267\u884C wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci\u3002";
      if (/还没有(可保存的)?状态图/.test(msg)) return "\u5148\u6267\u884C wxgame_explore\uFF08\u53EF\u4F20 seed \u590D\u73B0\u3001resume \u7EED\u8DD1\uFF09\u7D2F\u79EF\u72B6\u6001\u56FE\uFF0C\u518D\u8C03\u7528 wxgame_state_graph\u3002";
      if (/未识别到 .*Pixi 引擎/.test(msg)) return 'Pixi \u6E38\u620F\u9700\u80FD\u627E\u5230\u5E26 stage \u7684\u5E94\u7528\u5B9E\u4F8B\uFF1A\u628A\u5E94\u7528\u5B9E\u4F8B\u6302\u5230\u5168\u5C40\u540E\u91CD\u65B0 wxgame_attach\uFF0C\u6216\u8C03\u7528 wxgame_node_tree \u65F6\u4F20 pixiExpr\uFF08\u5982 "GameGlobal.app"\uFF09\u3002';
      if (/超时/.test(msg)) return "\u53EF\u9002\u5F53\u589E\u5927\u8D85\u65F6\u53C2\u6570\uFF0C\u6216\u786E\u8BA4\u6E38\u620F\u5DF2\u8FDB\u5165\u53EF\u4EA4\u4E92\u72B6\u6001\u3002";
      return null;
    }
    function send(msg) {
      process.stdout.write(JSON.stringify(msg) + "\n");
    }
    function reply(id, result) {
      send({ jsonrpc: "2.0", id, result });
    }
    function replyError(id, code, message, data) {
      send({ jsonrpc: "2.0", id, error: { code, message, ...data ? { data } : {} } });
    }
    async function handleCall(id, name, args) {
      const tool = TOOL_MAP.get(name);
      if (!tool) {
        replyError(id, -32602, "\u672A\u77E5\u5DE5\u5177: " + name + "\uFF08\u53EF\u7528\u5DE5\u5177\u89C1 tools/list\uFF09");
        return;
      }
      const input = args || {};
      const invalid = validateArgs(tool, input);
      if (invalid.length) {
        reply(id, {
          content: [
            {
              type: "text",
              text: "\u53C2\u6570\u6821\u9A8C\u5931\u8D25:\n- " + invalid.join("\n- ") + "\n\u5EFA\u8BAE: \u68C0\u67E5\u53C2\u6570\u540D\u4E0E\u53D6\u503C\u8303\u56F4\uFF0C\u53EF\u8C03\u7528 tools/list \u67E5\u770B inputSchema\u3002"
            }
          ],
          isError: true
        });
        return;
      }
      try {
        const result = await tool.handler(input);
        reply(id, normalizeResult(tool, result));
      } catch (e) {
        const message = e && e.message ? e.message : String(e);
        const hint = hintForError(message);
        reply(id, {
          content: [{ type: "text", text: "\u5DE5\u5177\u6267\u884C\u5931\u8D25: " + message + (hint ? "\n\u5EFA\u8BAE: " + hint : "") }],
          isError: true
        });
      }
    }
    async function handle(msg) {
      const { id, method, params } = msg;
      const isNotification = id === void 0 || id === null;
      switch (method) {
        case "initialize":
          reply(id, {
            protocolVersion: params && params.protocolVersion || "2024-11-05",
            capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            instructions: "\u5FAE\u4FE1\u5C0F\u6E38\u620F\u81EA\u52A8\u5316\u6D4B\u8BD5\u5DE5\u5177\u3002\u5148 wxgame_attach\uFF1B\u591A\u6B65\u64CD\u4F5C\u4F18\u5148\u7528 wxgame_run \u6279\u91CF\u6267\u884C\uFF08\u4E00\u6B21\u8C03\u7528\u5B8C\u6210\u622A\u56FE\u2192\u627E\u56FE\u2192\u70B9\u51FB\u2192\u7B49\u5F85\u2192\u65AD\u8A00\uFF09\uFF1B\u5355\u4E2A\u52A8\u4F5C\u7528 layout/screenshot/find_image/tap/drag/state/wait_for/assert\uFF1B\u56DE\u5F52\u7528 wxgame_autoplay\uFF0C\u8986\u76D6\u7387\u589E\u76CA\u63A2\u7D22\u7528 wxgame_explore\uFF08\u53EF\u4F20 goal \u505A\u76EE\u6807\u5BFC\u5411\u63A2\u7D22\uFF09\uFF1B\u8FD0\u884C\u65F6\u5F02\u5E38\u7528 wxgame_trace\uFF08\u9ED8\u8BA4\u5206\u9875\uFF09\uFF0C\u8986\u76D6\u7387\u7528 wxgame_coverage\uFF1B\u89C6\u89C9\u5224\u5B9A\u7528 wxgame_visual_ai / wxgame_visual_check\uFF0C\u6027\u80FD\u4E0E\u5E27\u7A33\u5B9A\u6027\u7528 wxgame_perf\uFF08frames / throttle\uFF09\uFF1B\u6545\u969C\u6CE8\u5165\u3001\u6C99\u7BB1\u3001\u65F6\u949F\u5FEB\u8FDB\u3001\u5B58\u6863\u635F\u574F\u4E0E\u5B58\u6863\u77E9\u9635\u7528 wxgame_inject\uFF1B\u63A2\u7D22\u72B6\u6001\u56FE\u7528 wxgame_state_graph\uFF08analyze / cases\uFF09\uFF1B\u5206\u652F\u7EA7\u8986\u76D6\u770B wxgame_coverage stop \u8FD4\u56DE\u7684 branchPct \u4E0E partialBranches\uFF1B\u7F51\u7EDC\u5931\u8D25\u6CE8\u5165\u4E0E\u5F55\u5236\u56DE\u653E\u7528 wxgame_network\uFF1B\u8F93\u5165\u9C81\u68D2\u6027\u7528 wxgame_fuzz\uFF1B\u957F\u7A33\u4E0E\u6CC4\u6F0F\u7528 wxgame_soak\uFF1B\u751F\u547D\u5468\u671F\u7528 wxgame_lifecycle\uFF1B\u4E1A\u52A1\u7EA6\u675F\u7528 wxgame_invariants\uFF1B\u5206\u8FA8\u7387\u4E0E\u5B89\u5168\u533A\u7528 wxgame_emulate\uFF1B\u4E0A\u7EBF\u524D\u7528 wxgame_preflight\uFF1Bwxgame_ci \u4E00\u6761\u547D\u4EE4\u8DD1\u5B8C\u6574\u6D41\u6C34\u7EBF\u5E76\u8FD4\u56DE passed/exitCode\uFF08\u73A9\u6CD5\u53C2\u6570\u7EE7\u627F\u6700\u8FD1\u7684 autoplay/explore \u914D\u7F6E\uFF09\uFF1Bwxgame_analyze \u8F93\u51FA\u5F02\u5E38\u5F52\u56E0\uFF0Cwxgame_report \u751F\u6210 HTML + JUnit \u62A5\u544A\u3002\u6807\u51C6\u6D41\u7A0B\u53EF\u4ECE prompts/list \u83B7\u53D6\uFF08smoke / regression / preflight / deep\uFF09\uFF0C\u62A5\u544A\u4E0E\u6700\u8FD1\u8FD0\u884C\u7ED3\u679C\u53EF\u4ECE resources/list \u8BFB\u53D6\u3002\u4EC5\u652F\u6301\u5FAE\u4FE1\u5F00\u53D1\u8005\u5DE5\u5177\u6A21\u62DF\u5668\u3002"
          });
          return;
        case "notifications/initialized":
        case "notifications/cancelled":
          return;
        case "ping":
          if (!isNotification) reply(id, {});
          return;
        case "tools/list":
          reply(id, {
            tools: TOOLS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              ...t.outputSchema ? { outputSchema: t.outputSchema } : {},
              ...ANNOTATIONS[t.name] ? { annotations: ANNOTATIONS[t.name] } : {}
            }))
          });
          return;
        case "tools/call":
          await handleCall(id, params && params.name, params && params.arguments);
          return;
        case "resources/list":
          reply(id, { resources: listResources() });
          return;
        case "resources/templates/list":
          reply(id, { resourceTemplates: [] });
          return;
        case "resources/read": {
          const uri = params && params.uri;
          const res = uri ? readResource(String(uri)) : null;
          if (!res) {
            replyError(id, -32002, "\u8D44\u6E90\u4E0D\u5B58\u5728: " + uri + "\uFF08\u53EF\u7528\u8D44\u6E90\u89C1 resources/list\uFF0Curi \u5F62\u5982 minigame://runs/latest \u6216 minigame://artifacts/<\u6587\u4EF6\u540D>\uFF09");
            return;
          }
          reply(id, { contents: [res] });
          return;
        }
        case "prompts/list":
          reply(id, { prompts: PROMPTS.list() });
          return;
        case "prompts/get": {
          const prompt = PROMPTS.get(params && params.name);
          if (!prompt) {
            replyError(id, -32602, "\u672A\u77E5 prompt: " + (params && params.name) + "\uFF08\u53EF\u7528 prompt \u89C1 prompts/list\uFF09");
            return;
          }
          reply(id, { messages: prompt.messages });
          return;
        }
        case "logging/setLevel":
          if (!isNotification) reply(id, {});
          return;
        default:
          if (!isNotification) replyError(id, -32601, "\u672A\u5B9E\u73B0\u7684\u65B9\u6CD5: " + method);
      }
    }
    var SCHEME = "minigame://";
    var MAX_RESOURCE_CHARS = 200 * 1024;
    function artifactsDirOf() {
      return driver && driver.artifactsDir || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, "artifacts");
    }
    function listResources() {
      const list = [];
      if (lastRun) {
        list.push({
          uri: SCHEME + "runs/latest",
          name: "\u6700\u8FD1\u4E00\u6B21\u8FD0\u884C\u7ED3\u679C",
          mimeType: "application/json",
          description: "\u6700\u8FD1\u4E00\u6B21 autoplay / explore / ci / \u8BCA\u65AD\u7684\u5B8C\u6574\u7ED3\u679C\uFF08\u542B\u5F02\u5E38\u660E\u7EC6\u3001\u805A\u7C7B\u5206\u6790\u4E0E\u6027\u80FD\uFF09"
        });
      }
      list.push({
        uri: SCHEME + "config/gameplay",
        name: "\u73A9\u6CD5\u914D\u7F6E",
        mimeType: "application/json",
        description: "wxgame_ci \u4F1A\u7EE7\u627F\u7684\u73A9\u6CD5\u53C2\u6570\uFF08\u6765\u81EA\u6700\u8FD1\u4E00\u6B21 autoplay / explore\uFF09"
      });
      const dir = path.join(artifactsDirOf(), "reports");
      let files = [];
      try {
        files = fs.readdirSync(dir).filter((f) => /\.(html|xml)$/.test(f)).map((f) => ({ f: "reports/" + f, mtime: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime).slice(0, 20);
      } catch (e) {
      }
      for (const { f } of files) {
        const isXml = f.endsWith(".xml");
        list.push({
          uri: SCHEME + "artifacts/" + encodeURIComponent(f),
          name: f,
          mimeType: isXml ? "application/xml" : "text/html",
          description: isXml ? "JUnit \u62A5\u544A" : "HTML \u6D4B\u8BD5\u62A5\u544A\uFF08\u8BFB\u53D6\u65F6\u4F1A\u53BB\u6389\u5185\u5D4C\u56FE\u7247\u4EE5\u63A7\u5236\u4F53\u79EF\uFF09"
        });
      }
      return list;
    }
    function readResource(uri) {
      if (uri === SCHEME + "runs/latest") {
        return {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(lastRun ? { run: lastRun.run, anomalies: lastRun.anomalies, perf: lastRun.perf } : { note: "\u8FD8\u6CA1\u6709\u8FD0\u884C\u8BB0\u5F55" })
        };
      }
      if (uri === SCHEME + "config/gameplay") {
        return { uri, mimeType: "application/json", text: JSON.stringify(lastGameplay) };
      }
      const prefix = SCHEME + "artifacts/";
      if (!uri.startsWith(prefix)) return null;
      let rel;
      try {
        rel = decodeURIComponent(uri.slice(prefix.length));
      } catch (e) {
        return null;
      }
      const file = safeWritePath(rel, artifactsDirOf());
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
      const isXml = file.endsWith(".xml");
      let text = fs.readFileSync(file, "utf8");
      if (!isXml) text = text.replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/g, "[image]");
      let truncated = false;
      if (text.length > MAX_RESOURCE_CHARS) {
        text = text.slice(0, MAX_RESOURCE_CHARS);
        truncated = true;
      }
      return { uri, mimeType: isXml ? "application/xml" : "text/html", text, truncated };
    }
    function start2() {
      const rl = readline.createInterface({ input: process.stdin, terminal: false });
      rl.on("line", (line) => {
        const text = line.trim();
        if (!text) return;
        let msg;
        try {
          msg = JSON.parse(text);
        } catch (e) {
          replyError(null, -32700, "JSON \u89E3\u6790\u5931\u8D25");
          return;
        }
        handle(msg).catch((e) => {
          process.stderr.write("[minigame-autotest] \u5904\u7406\u6D88\u606F\u5931\u8D25: " + (e && e.stack ? e.stack : e) + "\n");
          if (msg && msg.id !== void 0 && msg.id !== null) {
            replyError(msg.id, -32603, e && e.message ? e.message : String(e));
          }
        });
      });
      rl.on("close", () => {
        if (driver) driver.close();
        process.exit(0);
      });
      process.stderr.write(`[minigame-autotest] MCP \u670D\u52A1\u5DF2\u542F\u52A8\uFF08stdio\uFF09\uFF0C\u5DE5\u5177 ${TOOLS.length} \u4E2A
`);
    }
    if (require.main === module2) start2();
    module2.exports = {
      TOOLS,
      start: start2,
      // 离线测试钩子：不连 CDP 也能替换驱动、注入运行记录（仅测试使用）
      __test: {
        setDriver: (d) => {
          driver = d;
        },
        setGameplay: (g) => {
          lastGameplay = { ...g };
        },
        setLastRun: (r) => {
          lastRun = r;
        },
        reset: () => {
          resetAnalyzers();
          lastRun = null;
          lastGameplay = {};
        },
        handle: (name, args) => {
          const tool = TOOL_MAP.get(name);
          return tool.handler(args || {});
        }
      }
    };
  }
});

// entry.js
var { start } = require_server();
Promise.resolve().then(start).catch((e) => {
  process.stderr.write("[minigame-autotest] \u542F\u52A8\u5931\u8D25: " + (e && e.stack ? e.stack : e) + "\n");
  process.exit(1);
});
//# sourceMappingURL=server.js.map
