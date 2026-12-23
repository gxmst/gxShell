// Production host safety helpers linked to the host environment color tag.
// Red hosts ("red") are treated as production environments across broadcast
// input, batch commands, multi-line pastes, and high-impact quick snippets.

export function isProdProfile(profile?: { color?: string } | null): boolean {
  return String(profile?.color || "").toLowerCase() === "red";
}

const DANGEROUS_PROD_PATTERNS: RegExp[] = [
  /(?:^|[;&|]\s*)(?:sudo\s+)?rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\b|--recursive\b|--force\b)/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?(?:reboot|shutdown|poweroff|halt|init\s+[06])\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?(?:kill|pkill|killall)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?systemctl\s+(?:stop|restart|reload|disable|mask)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?service\s+\S+\s+(?:stop|restart|reload)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?docker\s+(?:rm|rmi|stop|kill|restart|system\s+prune|volume\s+rm|compose\s+down)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?(?:mkfs\S*|fdisk|parted|dd\s+)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?(?:iptables|ip6tables|nft|ufw|firewall-cmd)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?(?:chmod|chown)\s+-R\b/i,
  /\b(?:DROP\s+(?:DATABASE|TABLE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/i,
  /(?:^|[;&|]\s*)(?:sudo\s+)?nginx\s+-s\s+stop\b/i,
  />\s*\/(?:etc|boot|usr|var\/lib)\//i,
];

export function isDangerousProdCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return DANGEROUS_PROD_PATTERNS.some((pattern) => pattern.test(trimmed));
}
