/**
 * @license GPS.js v0.10.0 12/8/2026
 * https://raw.org/software/libraries/gps-js/
 *
 * Copyright (c) 2026, Robert Eisele (https://raw.org/)
 * Licensed under the MIT license.
 **/
import type { GPSState, LatLon, NMEA, NMEAByType } from './types.d.mts';
export type { FAAMode, GBS, GGA, GGAQuality, GLL, GNS, GRS, GSA, GST, GPSState, GSV, HDT, LatLon, NavigationStatus, NMEA, NMEAByType, RMC, Satellite, TXT, VTG, ZDA, } from './types.d.mts';
interface TXTBuffer {
    total: number;
    parts: Array<string | null>;
    received: number;
    timer: ReturnType<typeof setTimeout> | null;
}
type SentencePayload<T extends NMEA> = T extends NMEA ? Omit<T, 'raw' | 'valid' | 'type'> : never;
type Parser<T extends NMEA = NMEA> = (sentence: string, fields: string[]) => SentencePayload<T>;
type ParserRegistry = {
    [Type in keyof NMEAByType]: Parser<NMEAByType[Type]>;
};
export type GPSListener<T extends NMEA = NMEA> = (data: T) => void;
type StoredGPSListener = GPSListener<NMEA> & {
    listener?: GPSListener<NMEA>;
};
type InternalGPSState = GPSState & {
    txtBuffer: Record<string, TXTBuffer>;
};
export declare class GPS {
    readonly events: Record<string, StoredGPSListener[]>;
    readonly state: InternalGPSState;
    private readonly satellites;
    private readonly activeSatellites;
    private partialBuffer;
    static readonly parsers: ParserRegistry;
    /**
     * Parses one NMEA sentence without touching any receiver state.
     *
     * Returns false for unsupported or malformed lines. A recognized sentence
     * with a wrong checksum comes back with valid: false.
     */
    static Parse(line: string): false | NMEA;
    /**
     * Returns the two-digit hex checksum of a sentence, e.g. to send commands to a receiver:
     *
     *   const command = '$PMTK220,1000';
     *   port.write(`${command}*${GPS.Checksum(command)}\r\n`);
     *
     * A leading '$' or '!' and anything from '*' on are ignored.
     */
    static Checksum(sentence: string): string;
    /** Initial heading (N=0, E=90, S=180, W=270) in degrees from point 1 to point 2. */
    static Heading(latFrom: number, lonFrom: number, latTo: number, lonTo: number): number;
    /**
     * Great-circle distance in kilometers.
     *
     * Haversine formula, R.W. Sinnott, "Virtues of the Haversine",
     * Sky and Telescope, vol. 68, no. 2, 1984, p. 159.
     * The Earth is not an exact sphere, so the model error may reach about 0.5%.
     */
    static Distance(latFrom: number, lonFrom: number, latTo: number, lonTo: number): number;
    /** Length of a path in kilometers. */
    static TotalDistance(path: readonly LatLon[]): number;
    /**
     * The point reached when travelling the given distance (km) along a great circle
     * with the given initial heading (degrees), the inverse of Heading() and Distance().
     */
    static Destination(lat: number, lon: number, heading: number, distance: number): LatLon;
    /**
     * Feeds one full NMEA line (starting with '$', without the line break).
     * Emits 'data' and the sentence type on success.
     *
     * Returns false for lines GPS.Parse() rejects. Sentences that fail to parse
     * despite a valid checksum throw; every failure is counted in state.errors.
     */
    update(line: string): boolean;
    /**
     * Feeds streaming data, split at arbitrary points. Accepts "\r\n" and "\n" line breaks
     * and skips noise in front of a '$'.
     *
     * All complete lines are processed even if one of them throws; the first error is
     * re-thrown afterwards.
     */
    updatePartial(chunk: string): void;
    /**
     * Subscribes to an event: 'data' for every sentence, or a sentence type such as 'GGA'.
     * Returns this, for chaining.
     */
    on(event: 'data', callback: GPSListener): this;
    on<T extends keyof NMEAByType>(event: T, callback: GPSListener<NMEAByType[T]>): this;
    /**
     * Subscribes to the next occurrence of an event only.
     * Returns this, for chaining.
     */
    once(event: 'data', callback: GPSListener): this;
    once<T extends keyof NMEAByType>(event: T, callback: GPSListener<NMEAByType[T]>): this;
    /**
     * Removes a listener. If callback is omitted, all listeners of the event are removed.
     * Returns this, for chaining.
     */
    off(event: 'data', callback?: GPSListener): this;
    off<T extends keyof NMEAByType>(event: T, callback?: GPSListener<NMEAByType[T]>): this;
    /** Emits an event to all listeners. */
    emit(event: string, data: NMEA): void;
    /** Merges a valid record into the state and keeps the short-term satellite caches fresh. */
    private updateState;
    /**
     * Sentences without a date (GGA, GLL, GNS) get the current UTC day from the parser.
     * In the state, they take the day of the previous time instead, rolling over at midnight,
     * so a replayed log or a receiver clock ahead of the system clock keeps a consistent date.
     */
    private updateTime;
    private updateMotion;
    private updateSatellites;
    private assembleTXT;
    private dropTXT;
}
export default GPS;
