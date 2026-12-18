const prefixPattern = '[A-Za-z][A-Za-z0-9_-]*';

const syntaxRegex = new RegExp(
    `\\{\\{(?:(${prefixPattern}):)?([^{}|]+)(?:\\|[^{}]*)?\\}\\}|` +
    `\\[\\[(?:(${prefixPattern}):)?([^\\]|]+)(?:\\|[^\\[\\]]*)?\\]\\]`,
    'i'
);

function getCodeRanges(content) {
    const ranges = [];
    let index = 0;

    while (index < content.length) {
        if (content[index] !== '`') {
            index++;
            continue;
        }

        let length = 1;
        while (content[index + length] === '`') length++;

        const closingStart = content.indexOf('`'.repeat(length), index + length);
        if (closingStart !== -1) {
            ranges.push([index, closingStart + length]);
            index = closingStart + length;
        } else {
            index += length;
        }
    }

    return ranges;
}

function findSyntaxMatch(content) {
    return findSyntaxMatches(content)[0] || null;
}

// users sometimes paste a wiki prefix with an emoji in it, turning
// [[mh:fisch:Fish]] into [[mh:<fisch:123>:Fish]] or [[mh<fisch:123>fisch]]
// (discord's autocomplete eats the colons). rebuild the colons when the emoji
// replaced them, and keep the emoji name either way.
function stripEmojiMarkup(content) {
    return String(content).replace(/<a?:?([A-Za-z0-9_~]+):\d+>/g, (match, name, offset, whole) => {
        const before = whole[offset - 1];
        const after = whole[offset + match.length];
        if (before === ":" && after === ":") return name;
        // put back the colon(s) the emoji replaced.
        if (before === ":" && after !== ":") return `${name}:`;
        if (before !== ":" && after === ":") return `:${name}`;
        return `:${name}:`;
    });
}

function findSyntaxMatches(content) {
    const cleaned = stripEmojiMarkup(content);
    const codeRanges = getCodeRanges(cleaned);
    const matcher = new RegExp(syntaxRegex.source, `${syntaxRegex.flags}g`);
    const matches = [];

    for (let match; (match = matcher.exec(cleaned)) !== null;) {
        const isInCode = codeRanges.some(([start, end]) => match.index >= start && match.index < end);
        if (!isInCode) matches.push(match);
    }

    return matches;
}

module.exports = { findSyntaxMatch, findSyntaxMatches };
