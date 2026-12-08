"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/gps.ts
var gps_exports = {};
__export(gps_exports, {
  GPS: () => GPS,
  default: () => gps_default
});
module.exports = __toCommonJS(gps_exports);
/**
 * @license GPS.js v0.10.0 12/8/2026
 * https://raw.org/software/libraries/gps-js/
 *
 * Copyright (c) 2026, Robert Eisele (https://raw.org/)
 * Licensed under the MIT license.
 **/
var D2R = Math.PI / 180;
var KNOTS_TO_KMH = 1.852;
var EARTH_RADIUS = 6372.8;
var DAY = 864e5;
var SATELLITE_TIMEOUT = 3e3;
var TXT_TIMEOUT = 1e4;
var MAX_PENDING = 65536;
var CR = 13;
var DOLLAR = 36;
var COMMA = 44;
var CHAR_0 = 48;
var CHAR_9 = 57;
var CHAR_A = 97;
var CHAR_F = 102;
var INVALID_TEXT_CHARACTER = /[\r\n$*,!\\~\u007F]/;
var SYSTEM_NAMES = ["unknown", "GPS", "GLONASS", "Galileo", "BeiDou", "QZSS", "NavIC"];
var GGA_QUALITY = [
  null,
  // 0: no fix
  "fix",
  // 1: SPS fix
  "dgps-fix",
  // 2: differential fix
  "pps-fix",
  // 3: PPS fix
  "rtk",
  // 4: RTK fixed
  "rtk-float",
  // 5: RTK float
  "estimated",
  // 6: dead reckoning
  "manual",
  // 7
  "simulated"
  // 8
];
var GSA_FIX = [
  void 0,
  // 0: not defined
  null,
  // 1: no fix
  "2D",
  "3D"
];
var GSA_MODE = /* @__PURE__ */ new Map([
  ["M", "manual"],
  ["A", "automatic"]
]);
var STATUS = /* @__PURE__ */ new Map([
  ["A", "active"],
  ["V", "void"]
]);
var NAVIGATION_STATUS = /* @__PURE__ */ new Map([
  ["S", "safe"],
  ["C", "caution"],
  ["U", "unsafe"],
  ["V", "not valid"]
]);
var FAA_MODE = /* @__PURE__ */ new Map([
  ["A", "autonomous"],
  ["D", "differential"],
  ["E", "estimated"],
  // dead reckoning
  ["M", "manual input"],
  ["S", "simulated"],
  ["N", "not valid"],
  ["P", "precise"],
  ["R", "rtk"],
  ["F", "rtk-float"]
]);
function decodeLetter(name, table, code) {
  if (code === "") return null;
  const value = table.get(code);
  if (value === void 0) {
    throw new Error(`INVALID ${name}: ${code}`);
  }
  return value;
}
function decodeDigit(name, table, code) {
  if (code === "") return null;
  const value = table[parseInt(code, 10)];
  if (value === void 0) {
    throw new Error(`INVALID ${name}: ${code}`);
  }
  return value;
}
function parseSystemId(systemId) {
  return SYSTEM_NAMES[systemId] ?? "unknown";
}
function parseSystem(sentence) {
  const talker = sentence.slice(1, 3);
  switch (talker) {
    case "GP":
      return "GPS";
    case "GQ":
    case "QZ":
      return "QZSS";
    case "GL":
      return "GLONASS";
    case "GA":
      return "Galileo";
    case "BD":
    case "GB":
      return "BeiDou";
    default:
      return talker;
  }
}
function twoDigits(text, at) {
  const high = text.charCodeAt(at) - CHAR_0;
  const low = text.charCodeAt(at + 1) - CHAR_0;
  if (high >= 0 && high <= 9 && low >= 0 && low <= 9) {
    return high * 10 + low;
  }
  return NaN;
}
function hexDigit(code) {
  if (code >= CHAR_0 && code <= CHAR_9) {
    return code - CHAR_0;
  }
  const lower = code | 32;
  if (lower >= CHAR_A && lower <= CHAR_F) {
    return lower - CHAR_A + 10;
  }
  return -1;
}
function parseHexByte(text) {
  if (text.length !== 2) return -1;
  const high = hexDigit(text.charCodeAt(0));
  const low = hexDigit(text.charCodeAt(1));
  return high === -1 || low === -1 ? -1 : high * 16 + low;
}
function parseNumber(num) {
  if (num === "" || num === void 0) return null;
  const value = parseFloat(num);
  if (Number.isNaN(value) && num.trim() === "") return null;
  return value;
}
function parseKnots(knots) {
  const value = parseNumber(knots);
  return value === null ? null : value * KNOTS_TO_KMH;
}
function parseDist(num, unit) {
  if (unit !== "M" && unit !== "") {
    throw new Error("Unknown unit: " + unit);
  }
  return parseNumber(num);
}
function parseTime(time, date = "") {
  if (!time) return null;
  const hours = twoDigits(time, 0);
  const minutes = twoDigits(time, 2);
  const seconds = twoDigits(time, 4);
  const dot = time.indexOf(".");
  const millis = dot === -1 ? 0 : +(time.slice(dot + 1) + "00").slice(0, 3);
  const timeOfDay = ((hours * 60 + minutes) * 60 + seconds) * 1e3 + millis;
  if (!date) {
    return new Date(startOfDay(Date.now()) + timeOfDay);
  }
  const day = twoDigits(date, 0);
  const month = twoDigits(date, 2) - 1;
  let year = twoDigits(date, 4);
  if (date.length === 8) {
    year = year * 100 + twoDigits(date, 6);
  } else {
    year += year < 73 ? 2e3 : 1900;
  }
  return new Date(Date.UTC(year, month, day) + timeOfDay);
}
function startOfDay(timestamp) {
  return timestamp - (timestamp % DAY + DAY) % DAY;
}
function parseCoord(coord, dir) {
  if (coord === "") return null;
  const dot = coord.indexOf(".");
  const split = Math.max(0, (dot === -1 ? coord.length : dot) - 2);
  const degrees = split === 0 ? 0 : parseFloat(coord.slice(0, split));
  const minutes = parseFloat(coord.slice(split));
  const sign = dir === "S" || dir === "W" ? -1 : 1;
  return sign * (degrees + minutes / 60);
}
function parseVariation(variation, dir) {
  if (variation === "" || dir === "") return null;
  return parseFloat(variation) * (dir === "W" ? -1 : 1);
}
function parseZoneOffset(hours, minutes) {
  if (hours === "" || minutes === "") return null;
  const magnitude = Math.abs(parseInt(hours, 10)) * 60 + parseInt(minutes, 10);
  return hours.trim().startsWith("-") ? -magnitude : magnitude;
}
function decodeText(text) {
  const invalid = INVALID_TEXT_CHARACTER.exec(text);
  if (invalid !== null) {
    throw new Error(`Message may not contain invalid character '${invalid[0]}'`);
  }
  let output = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char !== "^") {
      output += char;
      index += 1;
      continue;
    }
    const byte = parseHexByte(text.slice(index + 1, index + 3));
    if (text[index + 1] === "^") {
      output += "^";
      index += 2;
    } else if (byte !== -1) {
      output += String.fromCharCode(byte);
      index += 3;
    } else {
      output += "^";
      index += 1;
    }
  }
  return output;
}
var parsers = {
  // Global Positioning System Fix Data
  GGA(str, gga) {
    if (gga.length !== 16 && gga.length !== 14) {
      throw new Error("Invalid GGA length: " + str);
    }
    const hasDifferential = gga.length === 16;
    return {
      time: parseTime(gga[1]),
      lat: parseCoord(gga[2], gga[3]),
      lon: parseCoord(gga[4], gga[5]),
      alt: parseDist(gga[9], gga[10]),
      quality: decodeDigit("GGA FIX", GGA_QUALITY, gga[6]),
      satellites: parseNumber(gga[7]),
      hdop: parseNumber(gga[8]),
      geoidal: parseDist(gga[11], gga[12]),
      age: hasDifferential ? parseNumber(gga[13]) : null,
      stationID: hasDifferential ? parseNumber(gga[14]) : null
    };
  },
  // GPS DOP and active satellites
  GSA(str, gsa) {
    if (gsa.length !== 19 && gsa.length !== 20) {
      throw new Error("Invalid GSA length: " + str);
    }
    const satellites = [];
    for (let index = 3; index < 15; index++) {
      if (gsa[index] !== "") {
        satellites.push(parseInt(gsa[index], 10));
      }
    }
    const systemId = gsa.length === 20 ? parseNumber(gsa[18]) : null;
    return {
      mode: decodeLetter("GSA MODE", GSA_MODE, gsa[1]),
      fix: decodeDigit("GSA FIX", GSA_FIX, gsa[2]),
      satellites,
      pdop: parseNumber(gsa[15]),
      hdop: parseNumber(gsa[16]),
      vdop: parseNumber(gsa[17]),
      systemId,
      system: systemId !== null ? parseSystemId(systemId) : parseSystem(str)
    };
  },
  // Recommended Minimum data for GPS
  RMC(str, rmc) {
    if (rmc.length !== 13 && rmc.length !== 14 && rmc.length !== 15) {
      throw new Error("Invalid RMC length: " + str);
    }
    return {
      time: parseTime(rmc[1], rmc[9]),
      status: decodeLetter("RMC/GLL STATUS", STATUS, rmc[2]),
      lat: parseCoord(rmc[3], rmc[4]),
      lon: parseCoord(rmc[5], rmc[6]),
      speed: parseKnots(rmc[7]),
      track: parseNumber(rmc[8]),
      // heading (true)
      variation: parseVariation(rmc[10], rmc[11]),
      faa: rmc.length > 13 ? decodeLetter("FAA MODE", FAA_MODE, rmc[12]) : null,
      navStatus: rmc.length > 14 ? decodeLetter("NAVIGATION STATUS", NAVIGATION_STATUS, rmc[13]) : null
    };
  },
  // Track info
  VTG(str, vtg) {
    if (vtg.length !== 10 && vtg.length !== 11) {
      throw new Error("Invalid VTG length: " + str);
    }
    if (vtg[2] === "" && vtg[8] === "" && vtg[6] === "") {
      return {
        track: null,
        trackMagnetic: null,
        speed: null,
        faa: null
      };
    }
    if (vtg[2] !== "T") {
      throw new Error("Invalid VTG track mode: " + str);
    }
    if (vtg[8] !== "K" || vtg[6] !== "N") {
      throw new Error("Invalid VTG speed tag: " + str);
    }
    return {
      track: parseNumber(vtg[1]),
      // true heading
      trackMagnetic: parseNumber(vtg[3]),
      speed: parseKnots(vtg[5]),
      faa: vtg.length === 11 ? decodeLetter("FAA MODE", FAA_MODE, vtg[9]) : null
    };
  },
  // Satellites in view
  GSV(str, gsv) {
    if (gsv.length % 4 === 0) {
      throw new Error("Invalid GSV length: " + str);
    }
    const talker = str.slice(1, 3);
    const system = parseSystem(str);
    const satellites = [];
    for (let index = 4; index < gsv.length - 3; index += 4) {
      const prn = parseNumber(gsv[index]);
      const snr = parseNumber(gsv[index + 3]);
      let status = null;
      if (prn !== null) {
        status = snr !== null ? "tracking" : "in view";
      }
      satellites.push({
        prn,
        elevation: parseNumber(gsv[index + 1]),
        azimuth: parseNumber(gsv[index + 2]),
        snr,
        status,
        system,
        key: talker + prn
      });
    }
    return {
      msgNumber: parseNumber(gsv[2]),
      msgsTotal: parseNumber(gsv[1]),
      satsInView: parseNumber(gsv[3]),
      satellites,
      signalId: gsv.length % 4 === 2 ? parseNumber(gsv[gsv.length - 2]) : null,
      // NMEA 4.10
      system
    };
  },
  // Geographic Position - Latitude/Longitude
  GLL(str, gll) {
    if (gll.length !== 9 && gll.length !== 8) {
      throw new Error("Invalid GLL length: " + str);
    }
    return {
      time: parseTime(gll[5]),
      status: decodeLetter("RMC/GLL STATUS", STATUS, gll[6]),
      lat: parseCoord(gll[1], gll[2]),
      lon: parseCoord(gll[3], gll[4]),
      faa: gll.length === 9 ? decodeLetter("FAA MODE", FAA_MODE, gll[7]) : null
    };
  },
  // UTC Date / Time and Local Time Zone Offset
  ZDA(str, zda) {
    if (zda.length !== 8) {
      throw new Error("Invalid ZDA length: " + str);
    }
    return {
      time: parseTime(zda[1], zda[2] + zda[3] + zda[4]),
      offsetMin: parseZoneOffset(zda[5], zda[6])
    };
  },
  // Pseudorange Noise Statistics
  GST(str, gst) {
    if (gst.length !== 10) {
      throw new Error("Invalid GST length: " + str);
    }
    return {
      time: parseTime(gst[1]),
      rms: parseNumber(gst[2]),
      ellipseMajor: parseNumber(gst[3]),
      ellipseMinor: parseNumber(gst[4]),
      ellipseOrientation: parseNumber(gst[5]),
      latitudeError: parseNumber(gst[6]),
      longitudeError: parseNumber(gst[7]),
      heightError: parseNumber(gst[8])
    };
  },
  // Heading relative to True North
  HDT(str, hdt) {
    if (hdt.length !== 4) {
      throw new Error("Invalid HDT length: " + str);
    }
    return {
      heading: parseNumber(hdt[1]),
      trueNorth: hdt[2] === "T"
    };
  },
  // GNSS Range Residuals
  GRS(str, grs) {
    if (grs.length !== 16 && grs.length !== 18) {
      throw new Error("Invalid GRS length: " + str);
    }
    const res = [];
    for (let index = 3; index <= 14; index++) {
      const residual = parseNumber(grs[index]);
      if (residual !== null) {
        res.push(residual);
      }
    }
    const extended = grs.length === 18;
    return {
      time: parseTime(grs[1]),
      mode: parseNumber(grs[2]),
      res,
      systemId: extended ? parseNumber(grs[15]) : null,
      signalId: extended ? parseNumber(grs[16]) : null
    };
  },
  // GNSS Satellite Fault Detection
  GBS(str, gbs) {
    if (gbs.length !== 10 && gbs.length !== 12) {
      throw new Error("Invalid GBS length: " + str);
    }
    const extended = gbs.length === 12;
    return {
      time: parseTime(gbs[1]),
      errLat: parseNumber(gbs[2]),
      errLon: parseNumber(gbs[3]),
      errAlt: parseNumber(gbs[4]),
      failedSat: parseNumber(gbs[5]),
      probFailedSat: parseNumber(gbs[6]),
      biasFailedSat: parseNumber(gbs[7]),
      stdFailedSat: parseNumber(gbs[8]),
      systemId: extended ? parseNumber(gbs[9]) : null,
      signalId: extended ? parseNumber(gbs[10]) : null
    };
  },
  // GNSS Fix Data
  GNS(str, gns) {
    if (gns.length !== 14 && gns.length !== 15) {
      throw new Error("Invalid GNS length: " + str);
    }
    return {
      time: parseTime(gns[1]),
      lat: parseCoord(gns[2], gns[3]),
      lon: parseCoord(gns[4], gns[5]),
      mode: gns[6],
      satsUsed: parseNumber(gns[7]),
      hdop: parseNumber(gns[8]),
      alt: parseNumber(gns[9]),
      sep: parseNumber(gns[10]),
      diffAge: parseNumber(gns[11]),
      diffStation: parseNumber(gns[12]),
      navStatus: gns.length === 15 ? decodeLetter("NAVIGATION STATUS", NAVIGATION_STATUS, gns[13]) : null
    };
  },
  // Text Transmission, NMEA0183-2 §6.3 ($--TXT,xx,xx,xx,c...c*hh)
  TXT(str, txt) {
    if (txt.length !== 6) {
      throw new Error("Invalid TXT length: " + str);
    }
    const total = parseInt(txt[1], 10);
    const index = parseInt(txt[2], 10);
    const id = parseInt(txt[3], 10);
    const rawPart = txt[4];
    if (!(total >= 1 && total <= 99)) {
      throw new Error("Invalid TXT total: " + txt[1]);
    }
    if (!(index >= 1 && index <= total)) {
      throw new Error("Invalid TXT index: " + txt[2]);
    }
    if (!(id >= 0 && id <= 99)) {
      throw new Error("Invalid TXT id: " + txt[3]);
    }
    if (rawPart.length > 61) {
      throw new Error("Invalid TXT message length: " + rawPart.length);
    }
    const part = decodeText(rawPart);
    if (part === "") {
      throw new Error("Invalid empty TXT message");
    }
    const single = total === 1;
    return {
      total,
      index,
      id,
      part,
      message: single ? part : null,
      completed: single,
      rawMessages: single ? [part] : [],
      system: parseSystem(str)
    };
  }
};
Object.setPrototypeOf(parsers, null);
var _GPS = class _GPS {
  constructor() {
    this.events = /* @__PURE__ */ Object.create(null);
    this.state = { errors: 0, processed: 0, txtBuffer: {} };
    this.satellites = /* @__PURE__ */ new Map();
    this.activeSatellites = /* @__PURE__ */ new Map();
    this.partialBuffer = "";
  }
  /**
   * Parses one NMEA sentence without touching any receiver state.
   *
   * Returns false for unsupported or malformed lines. A recognized sentence
   * with a wrong checksum comes back with valid: false.
   */
  static Parse(line) {
    if (typeof line !== "string" || line.length < 6 || line.charCodeAt(0) !== DOLLAR) return false;
    const star = line.indexOf("*", 1);
    const comma = line.indexOf(",", 1);
    if (star === -1 || comma === -1 || comma > star) return false;
    const checksumText = line.slice(star + 1).trim();
    const expected = parseHexByte(checksumText);
    if (expected === -1) return false;
    const type = line.slice(3, comma);
    const parser = _GPS.parsers[type];
    if (parser === void 0) return false;
    let checksum = 0;
    for (let index = 1; index <= comma; index++) {
      checksum ^= line.charCodeAt(index);
    }
    const fields = [type];
    let start = comma + 1;
    for (let index = start; index < star; index++) {
      const code = line.charCodeAt(index);
      checksum ^= code;
      if (code === COMMA) {
        fields.push(line.slice(start, index));
        start = index + 1;
      }
    }
    fields.push(line.slice(start, star));
    fields.push(checksumText);
    const valid = checksum === expected;
    let payload;
    try {
      payload = parser(line, fields);
    } catch (error) {
      if (!valid) return false;
      throw error;
    }
    const record = payload;
    record.raw = line;
    record.valid = valid;
    record.type = type;
    return record;
  }
  /**
   * Returns the two-digit hex checksum of a sentence, e.g. to send commands to a receiver:
   *
   *   const command = '$PMTK220,1000';
   *   port.write(`${command}*${GPS.Checksum(command)}\r\n`);
   *
   * A leading '$' or '!' and anything from '*' on are ignored.
   */
  static Checksum(sentence) {
    const first = sentence[0] === "$" || sentence[0] === "!" ? 1 : 0;
    const star = sentence.indexOf("*");
    const end = star === -1 ? sentence.length : star;
    let checksum = 0;
    for (let index = first; index < end; index++) {
      checksum ^= sentence.charCodeAt(index);
    }
    return (checksum < 16 ? "0" : "") + checksum.toString(16).toUpperCase();
  }
  /** Initial heading (N=0, E=90, S=180, W=270) in degrees from point 1 to point 2. */
  static Heading(latFrom, lonFrom, latTo, lonTo) {
    const longitudeDelta = (lonTo - lonFrom) * D2R;
    const latitudeFrom = latFrom * D2R;
    const latitudeTo = latTo * D2R;
    const east = Math.sin(longitudeDelta) * Math.cos(latitudeTo);
    const north = Math.cos(latitudeFrom) * Math.sin(latitudeTo) - Math.sin(latitudeFrom) * Math.cos(latitudeTo) * Math.cos(longitudeDelta);
    const heading = Math.atan2(east, north) / D2R;
    return (heading + 360) % 360;
  }
  /**
   * Great-circle distance in kilometers.
   *
   * Haversine formula, R.W. Sinnott, "Virtues of the Haversine",
   * Sky and Telescope, vol. 68, no. 2, 1984, p. 159.
   * The Earth is not an exact sphere, so the model error may reach about 0.5%.
   */
  static Distance(latFrom, lonFrom, latTo, lonTo) {
    const halfLatitudeDelta = (latTo - latFrom) * D2R * 0.5;
    const halfLongitudeDelta = (lonTo - lonFrom) * D2R * 0.5;
    const latitudeFrom = latFrom * D2R;
    const latitudeTo = latTo * D2R;
    const latitudeTerm = Math.sin(halfLatitudeDelta);
    const longitudeTerm = Math.sin(halfLongitudeDelta);
    const haversine = latitudeTerm * latitudeTerm + Math.cos(latitudeFrom) * Math.cos(latitudeTo) * longitudeTerm * longitudeTerm;
    return EARTH_RADIUS * 2 * Math.asin(Math.sqrt(haversine));
  }
  /** Length of a path in kilometers. */
  static TotalDistance(path) {
    let distance = 0;
    for (let index = 1; index < path.length; index++) {
      const previous = path[index - 1];
      const current = path[index];
      distance += _GPS.Distance(previous.lat, previous.lon, current.lat, current.lon);
    }
    return distance;
  }
  /**
   * The point reached when travelling the given distance (km) along a great circle
   * with the given initial heading (degrees), the inverse of Heading() and Distance().
   */
  static Destination(lat, lon, heading, distance) {
    const angle = distance / EARTH_RADIUS;
    const bearing = heading * D2R;
    const latitude = lat * D2R;
    const sinLatitude = Math.sin(latitude) * Math.cos(angle) + Math.cos(latitude) * Math.sin(angle) * Math.cos(bearing);
    const latitudeTo = Math.asin(sinLatitude);
    const longitudeDelta = Math.atan2(
      Math.sin(bearing) * Math.sin(angle) * Math.cos(latitude),
      Math.cos(angle) - Math.sin(latitude) * sinLatitude
    );
    const longitude = (lon + longitudeDelta / D2R + 540) % 360 - 180;
    return {
      lat: latitudeTo / D2R,
      lon: longitude
    };
  }
  /**
   * Feeds one full NMEA line (starting with '$', without the line break).
   * Emits 'data' and the sentence type on success.
   *
   * Returns false for lines GPS.Parse() rejects. Sentences that fail to parse
   * despite a valid checksum throw; every failure is counted in state.errors.
   */
  update(line) {
    const state = this.state;
    state.processed++;
    let record;
    try {
      record = _GPS.Parse(line);
    } catch (error) {
      state.errors++;
      throw error;
    }
    if (record === false) {
      state.errors++;
      return false;
    }
    if (record.valid) {
      if (record.type === "TXT") {
        this.assembleTXT(record);
      }
      this.updateState(record);
    } else {
      state.errors++;
    }
    this.emit("data", record);
    this.emit(record.type, record);
    return true;
  }
  /**
   * Feeds streaming data, split at arbitrary points. Accepts "\r\n" and "\n" line breaks
   * and skips noise in front of a '$'.
   *
   * All complete lines are processed even if one of them throws; the first error is
   * re-thrown afterwards.
   */
  updatePartial(chunk) {
    const buffer = chunk ? this.partialBuffer + chunk : this.partialBuffer;
    let start = 0;
    let failed = false;
    let failure;
    while (true) {
      const newline = buffer.indexOf("\n", start);
      if (newline === -1) break;
      const end = buffer.charCodeAt(newline - 1) === CR ? newline - 1 : newline;
      const dollar = buffer.lastIndexOf("$", end - 1);
      if (dollar >= start) {
        try {
          this.update(buffer.slice(dollar, end));
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
      start = newline + 1;
    }
    const pending = buffer.length - start;
    this.partialBuffer = pending > MAX_PENDING ? "" : buffer.slice(start);
    if (failed) {
      throw failure;
    }
  }
  on(event, callback) {
    const listener = callback;
    const listeners = this.events[event];
    this.events[event] = listeners === void 0 ? [listener] : [...listeners, listener];
    return this;
  }
  once(event, callback) {
    const listener = callback;
    const wrapper = (data) => {
      this.off(event, wrapper);
      listener.call(this, data);
    };
    wrapper.listener = listener;
    return this.on(event, wrapper);
  }
  off(event, callback) {
    const listeners = this.events[event];
    if (listeners === void 0) return this;
    const target = callback;
    const remaining = target === void 0 ? [] : listeners.filter((listener) => listener !== target && listener.listener !== target);
    if (remaining.length === 0) {
      delete this.events[event];
    } else {
      this.events[event] = remaining;
    }
    return this;
  }
  /** Emits an event to all listeners. */
  emit(event, data) {
    const listeners = this.events[event];
    if (listeners === void 0) return;
    for (const listener of listeners) {
      listener.call(this, data);
    }
  }
  /** Merges a valid record into the state and keeps the short-term satellite caches fresh. */
  updateState(data) {
    const state = this.state;
    switch (data.type) {
      case "GGA":
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        state.alt = data.alt;
        state.geoidal = data.geoidal;
        state.hdop = data.hdop;
        state.quality = data.quality;
        state.satsUsed = data.satellites;
        break;
      case "GNS":
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        state.alt = data.alt;
        state.geoidal = data.sep;
        state.hdop = data.hdop;
        state.satsUsed = data.satsUsed;
        break;
      case "GLL":
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        break;
      case "RMC":
        this.updateTime(data.time, true);
        state.lat = data.lat;
        state.lon = data.lon;
        this.updateMotion(data.speed, data.track);
        break;
      case "VTG":
        this.updateMotion(data.speed, data.track);
        break;
      case "ZDA":
        this.updateTime(data.time, true);
        break;
      case "HDT":
        state.heading = data.heading;
        state.trueNorth = data.trueNorth;
        break;
      case "GSA":
        this.activeSatellites.set(data.systemId ?? data.system, data.satellites);
        state.satsActive = [...this.activeSatellites.values()].flat();
        state.fix = data.fix;
        state.hdop = data.hdop;
        state.pdop = data.pdop;
        state.vdop = data.vdop;
        break;
      case "GSV":
        this.updateSatellites(data.satellites);
        break;
    }
  }
  /**
   * Sentences without a date (GGA, GLL, GNS) get the current UTC day from the parser.
   * In the state, they take the day of the previous time instead, rolling over at midnight,
   * so a replayed log or a receiver clock ahead of the system clock keeps a consistent date.
   */
  updateTime(time, dated) {
    const state = this.state;
    const previous = state.time?.getTime();
    if (time === null || dated || previous === void 0 || Number.isNaN(previous)) {
      state.time = time;
      return;
    }
    const timeOfDay = time.getTime() - startOfDay(time.getTime());
    let stamp = startOfDay(previous) + timeOfDay;
    if (stamp < previous - DAY / 2) {
      stamp += DAY;
    }
    state.time = new Date(stamp);
  }
  updateMotion(speed, track) {
    if (speed !== null) {
      this.state.speed = speed;
    }
    if (track !== null) {
      this.state.track = track;
    }
  }
  updateSatellites(satellites) {
    const now = Date.now();
    for (const satellite of satellites) {
      this.satellites.set(satellite.key, { satellite, seenAt: now });
    }
    const visible = [];
    for (const [key, entry] of this.satellites) {
      if (now - entry.seenAt < SATELLITE_TIMEOUT) {
        visible.push(entry.satellite);
      } else {
        this.satellites.delete(key);
      }
    }
    this.state.satsVisible = visible;
  }
  assembleTXT(data) {
    if (data.total === 1) return data;
    const buffers = this.state.txtBuffer;
    const key = `${data.system}#${data.id}`;
    let buffer = buffers[key];
    if (buffer !== void 0 && buffer.total !== data.total) {
      this.dropTXT(key);
      buffer = void 0;
    }
    if (buffer === void 0) {
      buffer = buffers[key] = {
        total: data.total,
        parts: new Array(data.total).fill(null),
        received: 0,
        timer: null
      };
      const timer = setTimeout(() => {
        this.state.errors++;
        delete buffers[key];
      }, TXT_TIMEOUT);
      timer.unref?.();
      buffer.timer = timer;
    }
    const partIndex = data.index - 1;
    if (buffer.parts[partIndex] === null) {
      buffer.received++;
    }
    buffer.parts[partIndex] = data.part;
    if (buffer.received === buffer.total) {
      this.dropTXT(key);
      data.message = buffer.parts.join("");
      data.completed = true;
      data.rawMessages = buffer.parts;
    } else {
      data.message = null;
      data.completed = false;
      data.rawMessages = [];
    }
    return data;
  }
  dropTXT(key) {
    const buffer = this.state.txtBuffer[key];
    if (buffer.timer !== null) {
      clearTimeout(buffer.timer);
    }
    delete this.state.txtBuffer[key];
  }
};
_GPS.parsers = parsers;
var GPS = _GPS;
var gps_default = GPS;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  GPS
});
const GPSExport = module.exports.default;
Object.defineProperty(GPSExport, "__esModule", { value: true });
GPSExport.default = GPSExport;
GPSExport.GPS = GPSExport;
module.exports = GPSExport;
//# sourceMappingURL=gps.js.map
