import { describe, expect, it } from "vitest";
import { isSeparator } from "../src/core/mbox";
import { decodeWords, htmlToText, parseAddresses, parseDate, parseParams } from "../src/core/mime";
import { envelopeDate, extractPart, parseLabels, render, sanitiseHtml, stripEnvelope, summarise } from "../src/core/message";
import { fake, split } from "./helpers";

const sum = (raw: Buffer | string) => {
  const { body, fromLine } = stripEnvelope(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
  return summarise(body, fromLine);
};
const show = (raw: Buffer | string) => render(stripEnvelope(Buffer.isBuffer(raw) ? raw : Buffer.from(raw)).body);

describe("splitting", () => {
  it("splits messages and reports offsets that address the original bytes", () => {
    const a = fake({ subject: "one" });
    const b = fake({ subject: "two" });
    const c = fake({ subject: "three" });
    const all = Buffer.from(a + b + c);
    const msgs = split(all);
    expect(msgs.map((m) => sum(m.data).subject)).toEqual(["one", "two", "three"]);
    for (const m of msgs) expect(all.subarray(m.offset, m.offset + m.length).equals(m.data)).toBe(true);
    expect(msgs[2].offset + msgs[2].length).toBe(all.length);
  });

  it("gives the same result whatever the read chunk size", () => {
    const text = Array.from({ length: 40 }, (_, i) => fake({ subject: `s${i}`, body: "x".repeat(i * 37) })).join("");
    const whole = split(text).map((m) => [m.offset, m.length]);
    for (const chunkSize of [7, 64, 1000, 4096]) {
      expect(split(text, { chunkSize }).map((m) => [m.offset, m.length])).toEqual(whole);
    }
    expect(whole.length).toBe(40);
  });

  it("does not split on an unescaped From line in a body", () => {
    const text = fake({ subject: "a", body: "Hello\n\nFrom here on it gets worse.\nFrom the top\nbye" }) + fake({ subject: "b" });
    expect(split(text).length).toBe(2);
  });

  it("unescapes >From in a body", () => {
    const text = fake({ body: "line\n>From me to you\n>>From quoted" });
    const s = sum(split(text)[0].data);
    expect(s.text).toContain("\nFrom me to you");
    expect(s.text).toContain(">>From quoted");
  });

  it("handles CRLF files", () => {
    const text = (fake({ subject: "a" }) + fake({ subject: "b" })).replace(/\n/g, "\r\n");
    const msgs = split(text);
    expect(msgs.map((m) => sum(m.data).subject)).toEqual(["a", "b"]);
    expect(sum(msgs[0].data).text).toMatch(/^Body of message \d+\.$/);
  });

  it("returns nothing for an empty file and for whitespace", () => {
    expect(split("")).toEqual([]);
    expect(split("\n\n\r\n")).toEqual([]);
  });

  it("keeps a final message that is cut off mid-part", () => {
    const text =
      fake({ subject: "whole" }) +
      fake({
        subject: "cut",
        headers: ['Content-Type: multipart/mixed; boundary="B"'],
        body: "--B\nContent-Type: text/plain\n\nvisible text\n--B\nContent-Type: application/pdf; name=a.pdf\nContent-Transfer-Encoding: base64\n\nJVBERi0xLjQK",
      }).trimEnd();
    const msgs = split(text);
    expect(msgs.length).toBe(2);
    const s = sum(msgs[1].data);
    expect(s.text).toBe("visible text");
    expect(s.attachments.map((a) => a.filename)).toEqual(["a.pdf"]);
  });

  it("resumes from a message boundary", () => {
    const text = fake({ subject: "a" }) + fake({ subject: "b" }) + fake({ subject: "c" });
    const all = split(text);
    const rest = split(text, undefined, all[1].offset);
    expect(rest.map((m) => sum(m.data).subject)).toEqual(["b", "c"]);
    expect(rest[0].offset).toBe(all[1].offset);
  });

  it("reports an oversized message by its head without holding it all", () => {
    const big = fake({ subject: "big", body: "y".repeat(60_000) });
    const text = fake({ subject: "a" }) + big + fake({ subject: "c" });
    const msgs = split(text, { chunkSize: 4096, maxMessageBytes: 10_000 });
    expect(msgs.length).toBe(3);
    expect(msgs[1].truncated).toBe(true);
    expect(msgs[1].length).toBe(Buffer.byteLength(big));
    expect(msgs[1].data.length).toBeLessThanOrEqual(10_000);
    expect(sum(msgs[1].data).subject).toBe("big");
    expect(sum(msgs[2].data).subject).toBe("c");
    expect(msgs[2].offset).toBe(msgs[1].offset + msgs[1].length);
  });

  it("recognises Gmail and Thunderbird separators only", () => {
    expect(isSeparator("From 1789@xxx Mon Jan 01 10:00:00 +0000 2024", "X-GM-THRID: 1")).toBe(true);
    expect(isSeparator("From - Mon Jan 01 10:00:00 2024", "X-Mozilla-Status: 0001")).toBe(true);
    expect(isSeparator("From MAILER-DAEMON Mon Jan  1 10:00:00 2024", "Date: x")).toBe(true);
    expect(isSeparator("From what I can tell it is fine", "Subject: looks like a header")).toBe(false);
    expect(isSeparator("From 1789@xxx Mon Jan 01 10:00:00 +0000 2024", "just prose")).toBe(false);
  });
});

describe("headers", () => {
  it("decodes RFC 2047 words, including a character split across two words", () => {
    expect(decodeWords("=?UTF-8?B?w6k=?= caf=?iso-8859-1?Q?=E9?=")).toBe("é café");
    expect(decodeWords("=?UTF-8?B?44GT44KT44Gr?= =?UTF-8?B?44Gh44Gv?=")).toBe("こんにちは");
    const bytes = Buffer.from("日本語", "utf8");
    const split2 = `=?UTF-8?B?${bytes.subarray(0, 4).toString("base64")}?= =?UTF-8?B?${bytes.subarray(4).toString("base64")}?=`;
    expect(decodeWords(split2)).toBe("日本語");
    expect(decodeWords("=?utf-8?Q?a_b=3Dc?=")).toBe("a b=c");
  });

  it("parses parameters, quoted and RFC 2231", () => {
    expect(parseParams('text/plain; charset="UTF-8"; format=flowed').params).toEqual({ charset: "UTF-8", format: "flowed" });
    expect(parseParams("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20v2.pdf").params.filename).toBe("résumé v2.pdf");
    expect(parseParams('attachment; filename*0="long na"; filename*1="me.txt"').params.filename).toBe("long name.txt");
    expect(parseParams('attachment; filename="=?UTF-8?B?w6k=?=.txt"').params.filename).toBe("é.txt");
    expect(parseParams('attachment; filename="a;b.txt"').params.filename).toBe("a;b.txt");
  });

  it("parses address lists", () => {
    expect(parseAddresses('"Smith, Jo" <JO@Example.com>, plain@example.com, =?UTF-8?B?w6k=?= <e@example.com>')).toEqual([
      { name: "Smith, Jo", address: "jo@example.com" },
      { name: "", address: "plain@example.com" },
      { name: "é", address: "e@example.com" },
    ]);
    expect(parseAddresses("undisclosed-recipients:;")).toEqual([]);
    expect(parseAddresses("Team: a@x.com, b@x.com;").map((a) => a.address)).toEqual(["a@x.com", "b@x.com"]);
  });

  it("parses dates and rejects nonsense", () => {
    expect(parseDate("Mon, 1 Jan 2024 10:00:00 +1100 (AEDT)")).toBe(Date.UTC(2023, 11, 31, 23, 0, 0));
    expect(parseDate("1 Jan 2024 10:00:00 GMT")).toBe(Date.UTC(2024, 0, 1, 10));
    expect(parseDate("not a date")).toBeNull();
    expect(parseDate("")).toBeNull();
    expect(parseDate("Mon, 1 Jan 1900 10:00:00 +0000")).toBeNull();
    expect(envelopeDate("From 1@xxx Mon Jan 01 10:00:00 +0000 2024")).toBe(Date.UTC(2024, 0, 1, 10));
    expect(envelopeDate("From - Mon Jan  1 10:00:00 2024")).toBe(Date.UTC(2024, 0, 1, 10));
  });

  it("parses Gmail labels, encoded and quoted", () => {
    expect(parseLabels("Inbox,Important,Opened,Work/Clients/Acme")).toEqual(["Inbox", "Important", "Opened", "Work/Clients/Acme"]);
    expect(parseLabels('Inbox,"Bills, 2024",Sent')).toEqual(["Inbox", "Bills, 2024", "Sent"]);
    expect(parseLabels("=?UTF-8?Q?Caf=C3=A9,Inbox?=")).toEqual(["Café", "Inbox"]);
  });
});

describe("summarise", () => {
  it("falls back for a missing date, and reports the fallback", () => {
    const s = sum(fake({ date: null, sep: "From 9@xxx Tue Feb 06 08:30:00 +0000 2024" }));
    expect(s.date).toBe(Date.UTC(2024, 1, 6, 8, 30));
    expect(s.dateFallback).toBe(true);
    const none = sum(fake({ date: "garbage", sep: "From nobody" }).replace("From nobody\n", ""));
    expect(none.date).toBeNull();
  });

  it("gives a message without a Message-ID a stable stand-in", () => {
    const raw = fake({ id: null, subject: "no id" });
    const a = sum(raw);
    expect(a.hasRealId).toBe(false);
    expect(a.messageId).toMatch(/^h:[0-9a-f]{24}$/);
    expect(sum(raw).messageId).toBe(a.messageId);
  });

  it("decodes charsets, including a wrong declaration", () => {
    const mk = (charset: string, bytes: Buffer, enc = "8bit") =>
      Buffer.concat([
        Buffer.from(`From 1@xxx Mon Jan 01 10:00:00 +0000 2024\nSubject: c\nContent-Type: text/plain; charset=${charset}\nContent-Transfer-Encoding: ${enc}\n\n`),
        bytes,
        Buffer.from("\n"),
      ]);
    expect(sum(mk("windows-1252", Buffer.from([0x93, 0x68, 0x69, 0x94, 0x20, 0x80]))).text).toBe("“hi” €");
    expect(sum(mk("iso-2022-jp", Buffer.from("\x1b$B$3$s$K$A$O\x1b(B", "latin1"))).text).toBe("こんにちは");
    expect(sum(mk("gb2312", Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))).text).toBe("你好");
    expect(sum(mk("iso-8859-1", Buffer.from("café ☕", "utf8"))).text).toBe("café ☕");
    expect(sum(mk("utf-8", Buffer.from([0x63, 0x61, 0x66, 0xe9]))).text).toBe("café");
    expect(sum(mk("no-such-charset", Buffer.from("plain", "utf8"))).text).toBe("plain");
    expect(sum(mk("utf-8", Buffer.from(Buffer.from("héllo wörld", "utf8").toString("base64")), "base64")).text).toBe("héllo wörld");
    expect(sum(mk("utf-8", Buffer.from("h=C3=A9llo=\n w=C3=B6rld"), "quoted-printable")).text).toBe("héllo wörld");
  });

  it("walks nested multipart, finds attachments, and indexes the plain alternative", () => {
    const raw = fake({
      subject: "nested",
      headers: ['Content-Type: multipart/mixed; boundary="OUT"'],
      body: [
        "preamble",
        "--OUT",
        'Content-Type: multipart/alternative; boundary="ALT"',
        "",
        "--ALT",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "plain version",
        "--ALT",
        "Content-Type: text/html; charset=utf-8",
        "",
        "<p>html <b>version</b></p>",
        "--ALT--",
        "--OUT",
        'Content-Type: application/pdf; name="report.pdf"',
        "Content-Disposition: attachment; filename=\"report.pdf\"",
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("%PDF-1.4 fake").toString("base64"),
        "--OUT",
        "Content-Type: message/rfc822",
        "",
        "Subject: forwarded",
        "",
        "inner body",
        "--OUT--",
      ].join("\n"),
    });
    const s = sum(raw);
    expect(s.text).toBe("plain version");
    expect(s.attachments.map((a) => [a.filename, a.mime, a.path])).toEqual([
      ["report.pdf", "application/pdf", "1.2"],
      ["message.eml", "message/rfc822", "1.3"],
    ]);
    const body = stripEnvelope(Buffer.from(raw)).body;
    expect(extractPart(body, "1.2")!.toString()).toBe("%PDF-1.4 fake");
    expect(extractPart(body, "1.3")!.toString()).toContain("Subject: forwarded");
    expect(extractPart(body, "1.9")).toBeNull();
  });

  it("uses html when there is no plain part", () => {
    const s = sum(fake({ headers: ["Content-Type: text/html; charset=utf-8"], body: "<style>p{color:red}</style><p>Hi&nbsp;there &amp; welcome</p><script>x()</script>" }));
    expect(s.text).toBe("Hi there & welcome");
  });

  it("treats a multipart with no usable boundary as text", () => {
    const s = sum(fake({ headers: ['Content-Type: multipart/mixed; boundary="NOPE"'], body: "just text really" }));
    expect(s.text).toBe("just text really");
  });

  it("survives a message that is only headers, or only garbage", () => {
    expect(sum("From 1@xxx Mon Jan 01 10:00:00 +0000 2024\nSubject: lonely\n").subject).toBe("lonely");
    expect(() => sum(Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x0a, 0x0a, 0x80]))).not.toThrow();
  });
});

describe("render", () => {
  it("inlines cid images and flags remote content", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const raw = fake({
      headers: ['Content-Type: multipart/related; boundary="R"'],
      body: [
        "--R",
        "Content-Type: text/html; charset=utf-8",
        "",
        '<img src="cid:logo@x"><img src="https://tracker.example/p.gif">',
        "--R",
        "Content-Type: image/png",
        "Content-ID: <logo@x>",
        "Content-Transfer-Encoding: base64",
        "",
        png.toString("base64"),
        "--R--",
      ].join("\n"),
    });
    const d = show(raw);
    expect(d.html).toContain(`src="data:image/png;base64,${png.toString("base64")}"`);
    expect(d.hasRemoteContent).toBe(true);
    expect(d.attachments[0].inline).toBe(true);
    expect(show(fake({ headers: ["Content-Type: text/html"], body: "<p>local only</p>" })).hasRemoteContent).toBe(false);
  });

  it("strips active content", () => {
    const out = sanitiseHtml(
      '<p onclick="x()">a</p><script>alert(1)</script><iframe src="//x"></iframe><meta http-equiv="refresh" content="0;url=http://x"><base href="http://x"><a href="javascript:alert(1)">l</a><form action="http://x"><input></form>',
    );
    expect(out).not.toMatch(/script|iframe|http-equiv|<base|onclick|javascript:/i);
    expect(out).toContain("<p>a</p>");
  });

  it("converts html to readable text", () => {
    expect(htmlToText("<div>one</div><div>two<br>three</div>&#8364;&#x41;")).toBe("one\ntwo\nthree\n€A");
  });
});
