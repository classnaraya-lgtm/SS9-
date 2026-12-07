/**
 * Runtime polyfills for ES2025/ES2026 built-ins used by pdfjs-dist v6+
 * (Map/WeakMap.prototype.getOrInsert[Computed], Promise.try, Promise.withResolvers,
 * Uint8Array base64/hex helpers, Response.prototype.bytes, URL.parse).
 *
 * Kept both as an executable installer (for main thread startup before pdfjs-dist loads)
 * and as a self-contained JS snippet string (injected at the top of the PDF.js module worker).
 */

export const ES_NEXT_POLYFILL_SNIPPET = `
(function installEsNextPolyfills(g) {
  if (!g) return;
  if (typeof Map !== 'undefined') {
    if (!Map.prototype.getOrInsert) {
      Object.defineProperty(Map.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert(key, defaultValue) {
          if (this.has(key)) return this.get(key);
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (!Map.prototype.getOrInsertComputed) {
      Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed(key, callbackfn) {
          if (this.has(key)) return this.get(key);
          if (typeof callbackfn !== 'function') {
            throw new TypeError('callbackfn is not a function');
          }
          var value = callbackfn(key);
          this.set(key, value);
          return value;
        },
      });
    }
  }
  if (typeof WeakMap !== 'undefined') {
    if (!WeakMap.prototype.getOrInsert) {
      Object.defineProperty(WeakMap.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert(key, defaultValue) {
          if (this.has(key)) return this.get(key);
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (!WeakMap.prototype.getOrInsertComputed) {
      Object.defineProperty(WeakMap.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed(key, callbackfn) {
          if (this.has(key)) return this.get(key);
          if (typeof callbackfn !== 'function') {
            throw new TypeError('callbackfn is not a function');
          }
          var value = callbackfn(key);
          this.set(key, value);
          return value;
        },
      });
    }
  }
  if (typeof Promise !== 'undefined') {
    if (typeof Promise.withResolvers !== 'function') {
      Object.defineProperty(Promise, 'withResolvers', {
        configurable: true,
        writable: true,
        value: function withResolvers() {
          var resolve;
          var reject;
          var promise = new this(function (res, rej) {
            resolve = res;
            reject = rej;
          });
          return { promise: promise, resolve: resolve, reject: reject };
        },
      });
    }
    if (typeof Promise.try !== 'function') {
      Object.defineProperty(Promise, 'try', {
        configurable: true,
        writable: true,
        value: function promiseTry(fn) {
          var args = new Array(arguments.length > 1 ? arguments.length - 1 : 0);
          for (var i = 1; i < arguments.length; i += 1) {
            args[i - 1] = arguments[i];
          }
          return new this(function (resolve) {
            resolve(fn.apply(undefined, args));
          });
        },
      });
    }
  }
  if (typeof Uint8Array !== 'undefined') {
    if (!Uint8Array.prototype.toBase64 && typeof g.btoa === 'function') {
      Object.defineProperty(Uint8Array.prototype, 'toBase64', {
        configurable: true,
        writable: true,
        value: function toBase64(options) {
          var alphabet = options && options.alphabet === 'base64url' ? 'base64url' : 'base64';
          var omitPadding = Boolean(options && options.omitPadding);
          var chunk = 0x8000;
          var parts = [];
          for (var i = 0; i < this.length; i += chunk) {
            var slice = this.subarray(i, i + chunk);
            parts.push(String.fromCharCode.apply(null, slice));
          }
          var encoded = g.btoa(parts.join(''));
          if (alphabet === 'base64url') {
            encoded = encoded.replace(/\\+/g, '-').replace(/\\//g, '_');
          }
          if (omitPadding) {
            encoded = encoded.replace(/=+$/, '');
          }
          return encoded;
        },
      });
    }
    if (!Uint8Array.fromBase64 && typeof g.atob === 'function') {
      Object.defineProperty(Uint8Array, 'fromBase64', {
        configurable: true,
        writable: true,
        value: function fromBase64(str) {
          if (typeof str !== 'string') {
            throw new TypeError('Input must be a string');
          }
          var clean = str.replace(/\\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
          while (clean.length % 4 !== 0) clean += '=';
          var bin = g.atob(clean);
          var out = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i += 1) {
            out[i] = bin.charCodeAt(i);
          }
          return out;
        },
      });
    }
    if (!Uint8Array.prototype.toHex) {
      Object.defineProperty(Uint8Array.prototype, 'toHex', {
        configurable: true,
        writable: true,
        value: function toHex() {
          var out = '';
          for (var i = 0; i < this.length; i += 1) {
            out += this[i].toString(16).padStart(2, '0');
          }
          return out;
        },
      });
    }
  }
  if (typeof Response !== 'undefined' && !Response.prototype.bytes) {
    Object.defineProperty(Response.prototype, 'bytes', {
      configurable: true,
      writable: true,
      value: function bytes() {
        return this.arrayBuffer().then(function (buf) {
          return new Uint8Array(buf);
        });
      },
    });
  }
  if (typeof URL !== 'undefined' && typeof URL.parse !== 'function') {
    Object.defineProperty(URL, 'parse', {
      configurable: true,
      writable: true,
      value: function parse(url, base) {
        try {
          return new URL(url, base);
        } catch (e) {
          return null;
        }
      },
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
`;

let installedOnMain = false;

export function installEsNextPolyfills(): void {
  if (installedOnMain) return;
  installedOnMain = true;

  const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : undefined);
  if (!g) return;

  type MapLikeProto = {
    getOrInsert?: (key: unknown, defaultValue: unknown) => unknown;
    getOrInsertComputed?: (key: unknown, callbackfn: (key: unknown) => unknown) => unknown;
  };

  if (typeof Map !== 'undefined') {
    const proto = Map.prototype as unknown as MapLikeProto;
    if (!proto.getOrInsert) {
      Object.defineProperty(Map.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert(this: Map<unknown, unknown>, key: unknown, defaultValue: unknown) {
          if (this.has(key)) return this.get(key);
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (!proto.getOrInsertComputed) {
      Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed(
          this: Map<unknown, unknown>,
          key: unknown,
          callbackfn: (key: unknown) => unknown
        ) {
          if (this.has(key)) return this.get(key);
          if (typeof callbackfn !== 'function') {
            throw new TypeError('callbackfn is not a function');
          }
          const value = callbackfn(key);
          this.set(key, value);
          return value;
        },
      });
    }
  }

  if (typeof WeakMap !== 'undefined') {
    const proto = WeakMap.prototype as unknown as MapLikeProto;
    if (!proto.getOrInsert) {
      Object.defineProperty(WeakMap.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert(
          this: WeakMap<object, unknown>,
          key: object,
          defaultValue: unknown
        ) {
          if (this.has(key)) return this.get(key);
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (!proto.getOrInsertComputed) {
      Object.defineProperty(WeakMap.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed(
          this: WeakMap<object, unknown>,
          key: object,
          callbackfn: (key: object) => unknown
        ) {
          if (this.has(key)) return this.get(key);
          if (typeof callbackfn !== 'function') {
            throw new TypeError('callbackfn is not a function');
          }
          const value = callbackfn(key);
          this.set(key, value);
          return value;
        },
      });
    }
  }

  const PromiseCtor = Promise as unknown as {
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
    try?: <T, A extends unknown[]>(fn: (...args: A) => T | PromiseLike<T>, ...args: A) => Promise<T>;
  };

  if (typeof PromiseCtor.withResolvers !== 'function') {
    Object.defineProperty(Promise, 'withResolvers', {
      configurable: true,
      writable: true,
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      },
    });
  }

  if (typeof PromiseCtor.try !== 'function') {
    Object.defineProperty(Promise, 'try', {
      configurable: true,
      writable: true,
      value: function promiseTry<T, A extends unknown[]>(
        fn: (...args: A) => T | PromiseLike<T>,
        ...args: A
      ) {
        return new Promise<T>((resolve) => {
          resolve(fn(...args));
        });
      },
    });
  }

  if (typeof Uint8Array !== 'undefined') {
    const u8Proto = Uint8Array.prototype as Uint8Array & {
      toBase64?: (options?: { alphabet?: 'base64' | 'base64url'; omitPadding?: boolean }) => string;
      toHex?: () => string;
    };
    const u8Ctor = Uint8Array as Uint8ArrayConstructor & {
      fromBase64?: (str: string) => Uint8Array;
    };

    if (!u8Proto.toBase64 && typeof g.btoa === 'function') {
      Object.defineProperty(Uint8Array.prototype, 'toBase64', {
        configurable: true,
        writable: true,
        value: function toBase64(
          this: Uint8Array,
          options?: { alphabet?: 'base64' | 'base64url'; omitPadding?: boolean }
        ) {
          const alphabet = options?.alphabet === 'base64url' ? 'base64url' : 'base64';
          const omitPadding = Boolean(options?.omitPadding);
          const chunk = 0x8000;
          const parts: string[] = [];
          for (let i = 0; i < this.length; i += chunk) {
            const slice = this.subarray(i, i + chunk);
            parts.push(String.fromCharCode(...slice));
          }
          let encoded = g.btoa(parts.join(''));
          if (alphabet === 'base64url') {
            encoded = encoded.replace(/\+/g, '-').replace(/\//g, '_');
          }
          if (omitPadding) {
            encoded = encoded.replace(/=+$/, '');
          }
          return encoded;
        },
      });
    }

    if (!u8Ctor.fromBase64 && typeof g.atob === 'function') {
      Object.defineProperty(Uint8Array, 'fromBase64', {
        configurable: true,
        writable: true,
        value: function fromBase64(str: string) {
          if (typeof str !== 'string') {
            throw new TypeError('Input must be a string');
          }
          let clean = str.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
          while (clean.length % 4 !== 0) clean += '=';
          const bin = g.atob(clean);
          const out = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) {
            out[i] = bin.charCodeAt(i);
          }
          return out;
        },
      });
    }

    if (!u8Proto.toHex) {
      Object.defineProperty(Uint8Array.prototype, 'toHex', {
        configurable: true,
        writable: true,
        value: function toHex(this: Uint8Array) {
          let out = '';
          for (let i = 0; i < this.length; i += 1) {
            out += this[i].toString(16).padStart(2, '0');
          }
          return out;
        },
      });
    }
  }

  if (
    typeof Response !== 'undefined' &&
    !(Response.prototype as Response & { bytes?: () => Promise<Uint8Array> }).bytes
  ) {
    Object.defineProperty(Response.prototype, 'bytes', {
      configurable: true,
      writable: true,
      value: function bytes(this: Response) {
        return this.arrayBuffer().then((buf) => new Uint8Array(buf));
      },
    });
  }

  if (typeof URL !== 'undefined' && typeof (URL as unknown as { parse?: unknown }).parse !== 'function') {
    Object.defineProperty(URL, 'parse', {
      configurable: true,
      writable: true,
      value: function parse(url: string | URL, base?: string | URL) {
        try {
          return new URL(url, base);
        } catch {
          return null;
        }
      },
    });
  }
}

installEsNextPolyfills();
