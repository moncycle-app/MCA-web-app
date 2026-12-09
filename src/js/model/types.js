/* moncycle.app
**
** Copyright (C) 2021-2026 Tech 4 Fertility, aka. T4F (https://tech4fertility.org)
** SPDX-License-Identifier: AGPL-3.0-or-later
**
** This program is free software: you can redistribute it and/or modify it under
** the terms of the GNU Affero General Public License as published by the Free
** Software Foundation, either version 3 of the License, or (at your option) any
** later version. It is distributed WITHOUT ANY WARRANTY; see the licence for details.
**
** https://www.moncycle.app
** https://github.com/moncycle-app/backend-api-web-app
*/

/* The shapes of the contract (api/moncycle_app_open_api.yaml), as JSDoc types for the editor. No code. */

/**
 * @typedef {Object} ApiError  the "error" of an answer that failed
 * @property {string} code
 * @property {string} message
 * @property {{issues?: {field: string, code: string, message: string}[], captchaRequired?: boolean}} [details]
 */

/**
 * @typedef {Object} Account  GET /account, plus allCyclesFirstDay (the startDate of the cycles of the copy) and allObservationPausedDates of GET /timeline_sync and newsUrl of GET /server_info
 * @property {number} userId
 * @property {string} nickname
 * @property {"cervicalMucus"|"fertilityCare"} method
 * @property {boolean} temperatureTracking
 * @property {string} [language]
 * @property {Settings} settings  the optional settings, each {value, isSet, default}
 * @property {Object} customSettings  for third-party apps: ignored by the web app
 * @property {string[]} allCyclesFirstDay  newest first
 * @property {string[]} allObservationPausedDates  newest first
 */

/**
 * @typedef {Object} Setting  an optional setting: `value` is what the app uses (the default while `isSet` is false)
 * @property {*} value
 * @property {boolean} isSet
 * @property {*} default
 */

/**
 * @typedef {Object} Settings
 * @property {Setting} timelineAscending
 * @property {Setting} autoMailExport
 * @property {Setting} dayBackgroundColor
 * @property {Setting} dateOrder  DAY_FIRST or MONTH_FIRST (the compact and the long date)
 * @property {Setting} temperatureUnit  "C" or "F" (the API always carries Celsius)
 * @property {Setting} notificationEmails
 */

/**
 * @typedef {Object} Day  one day, as the API gives it (a date with nothing stored is a full day with empty values)
 * @property {string} date  YYYY-MM-DD
 * @property {string|null} cycleStartDate
 * @property {number|null} cycleDay
 * @property {boolean} cycleFirstDay
 * @property {boolean} dayNotObserved
 * @property {"Red"|"Green"|"Yellow"|"White"|null} stampColor
 * @property {boolean} stampBaby
 * @property {boolean} isPeak
 * @property {number|null} counterStart
 * @property {boolean} sexUnion
 * @property {boolean} observationPaused
 * @property {string[]} freeMucusObservation
 * @property {string[]} freeMucusSensation
 * @property {string[]} freeOther
 * @property {number|null} temperature
 * @property {string|null} temperatureTime
 * @property {"VH"|"H"|"M"|"L"|"VL"|null} codifiedBleedingObservation  the flow
 * @property {boolean} codifiedBleedingBrown  brown or black bleeding, with a flow or without one
 * @property {"0"|"2"|"2W"|"4"|"6"|"8"|"10"|"10DL"|"10SL"|"10WL"|null} codifiedMucusSensation
 * @property {("B"|"C"|"G"|"K"|"P"|"Y"|"L")[]} codifiedMucusObservation  in that order, each once; [] when none
 * @property {"X1"|"X2"|"X3"|"AD"|null} codifiedNumberObservations
 * @property {"AP"|"RAP"|"LAP"|null} codifiedPainObservations
 * @property {"Up"|"Down"|"Right"|null} codifiedArrow
 * @property {string} comment
 * @property {string|null} lastWriteClientUtc
 * @property {string|null} lastWriteDb
 */

/**
 * @typedef {Object} Description  a keyword of the days; `type` is "observation", "sensation" or "undefined"
 * @property {number|null} id  null for one made here that the server has not created yet
 * @property {string} name
 * @property {"observation"|"sensation"|"undefined"} type
 * @property {number} useCount
 */

/**
 * @typedef {Object} Cycle  a cycle, as GET /cycle, the answers of its writes and `cycles` of GET /timeline_sync give it; it runs from startDate to
 * the day before the next cycle's. A cycle made on this device and not yet created by the server has a local id ("local-..."), revision 0.
 * @property {number|string} id  the server's (stays when the cycle moves), or a local one
 * @property {string} startDate  first day, YYYY-MM-DD
 * @property {string|null} title  the stored form, null when empty: then the timeline writes its own heading
 * @property {string|null} comment  the stored form, null when empty
 * @property {"cervicalMucus"|"fertilityCare"} method  the cycle's notation: its days are shown in it
 * @property {boolean} temperatureTracking  does the cycle record temperature (its curve)
 * @property {boolean} finished  read-only: a later cycle exists or one of its days is paused; its type is then frozen
 * @property {number} revision  read-only, sent back as If-Match
 * @property {string|null} lastWriteClientUtc
 * @property {string|null} lastWriteDb
 */

/**
 * @typedef {Object} CycleChange  a write of a cycle waiting in the queue (data_pending_cycles), one per cycle, in the order made
 * @property {number|string} id
 * @property {"create"|"update"|"delete"} op  POST /cycle (with the cycle's values), POST /cycle/{id} (`fields`), DELETE /cycle/{id}
 * @property {number} [base]  the revision the change was based on, sent as If-Match (none for a create)
 * @property {Object} [fields]  of an update: the fields changed (startDate, title, comment, method, temperatureTracking)
 * @property {string|null} lastWriteClientUtc
 */

export {};
