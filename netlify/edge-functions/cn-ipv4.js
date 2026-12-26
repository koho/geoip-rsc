const CN_TEXT_URL =
  "https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/cn.txt";

const CACHE_TTL_SECONDS = 3600;
const TABLE_NAME_REGEX = /^[A-Za-z0-9._-]+$/;
const IPV4_CIDR_REGEX =
  /^(?:\d{1,3}\.){3}\d{1,3}(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?$/;

/**
 * 静态嵌入的 RouterOS .rsc 脚本主体（不含第一行 :local tb 和 :local cidrs）
 * 请将 https://raw.githubusercontent.com/koho/geonet/refs/heads/release/cn-ipv4.rsc
 * 中 :local cidrs 之后的完整逻辑粘贴到此处。
 */
const RSC_SCRIPT_FOOTER = `:local gw [/ip route get [/ip route find routing-table=main dst-address=0.0.0.0/0] gateway];
/log info "syncing routing table: $tb";
:foreach cidr in=$cidrs do={
    :if ([:len [/ip route find dst-address=$cidr gateway=$gw routing-table=$tb]] = 0) do={/ip route add distance=1 dst-address=$cidr gateway=$gw routing-table=$tb;}
    :delay 50ms;
}
:foreach i in=[/ip route find gateway=$gw routing-table=$tb (comment).""=""] do={
    :local p [:find $cidrs [/ip route get $i dst-address]];
    :if ([:type $p]="nil") do={
        /ip route remove $i;
    }
    :delay 50ms;
}
/log info "updated routing table: $tb";
`;

export default async (request, context) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" },
    });
  }

  const url = new URL(request.url);
  const table = (url.searchParams.get("table") || "").trim();

  if (!table) {
    return new Response(
      'Missing required query parameter "table". Example: ?table=CN',
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } }
    );
  }

  if (!TABLE_NAME_REGEX.test(table)) {
    return new Response(
      'Invalid "table" parameter. Only letters, digits, ".", "_", and "-" are allowed.',
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } }
    );
  }

  try {
    const res = await fetch(CN_TEXT_URL);
    if (!res.ok) {
      return new Response(
        `Failed to download cn.txt (${res.status} ${res.statusText})`,
        { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } }
      );
    }

    const rawText = await res.text();
    const ipv4Cidrs = parseIPv4Cidrs(rawText);
    if (ipv4Cidrs.length === 0) {
      return new Response("No valid IPv4 CIDRs found in upstream cn.txt", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const rscOutput = buildRscScript(table, ipv4Cidrs);

    return new Response(request.method === "HEAD" ? null : rscOutput, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `inline; filename="${table}-ipv4.rsc"`,
        "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
        "Netlify-CDN-Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}, durable`,
        "X-CIDR-Count": String(ipv4Cidrs.length),
      },
    });
  } catch (err) {
    return new Response(`Internal Error: ${err.message || String(err)}`, {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
};

export const config = {
  path: "/cn-ipv4",
  cache: "manual",
};

/**
 * 从 text/cn.txt 中提取所有合法 IPv4 CIDR（过滤空行、注释及 IPv6）。
 */
export function parseIPv4Cidrs(text) {
  const result = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.includes(":")) {
      continue;
    }
    if (IPV4_CIDR_REGEX.test(line)) {
      result.push(line);
    }
  }
  return result;
}

/**
 * 组装最终的 RouterOS .rsc 脚本内容。
 */
export function buildRscScript(table, cidrs) {
  const cidrList = cidrs.map((c) => `"${c}"`).join(";");
  return [
    `:local tb "${table}";`,
    `:local cidrs {${cidrList}};`,
    RSC_SCRIPT_FOOTER,
  ].join("\n");
}
