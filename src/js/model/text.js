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

/* The stored form of a free text ("Texts you send", section 6 of the API's introduction): the twin of the server's
** day_format_clean_text (lib/day_format.php). Line endings as "\n", the control characters (Unicode Cc: NUL, BEL, ESC...) out
** except "\n" and "\t", both ends trimmed. Nothing else: a joiner inside an emoji sequence (U+200D), a direction mark, a soft
** hyphen stay as they are. PHP's trim() takes off spaces, tabs and line breaks only (not a no-break space): so does this one. */
export function clean_text(text) {
	return String(text ?? "").replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]+/gu, "").replace(/^[ \t\n]+|[ \t\n]+$/g, "");
}

// A label name as the server stores it: cleaned, then lower-cased (mb_strtolower).
export function clean_label(name) {
	return clean_text(name).toLowerCase();
}
