/**
 * Formats a timeout duration in milliseconds to a user-friendly string
 * @param milliseconds - The timeout duration in milliseconds
 * @returns A formatted string like "3 minutes", "2 minutes 30 seconds", or "45 seconds"
 */
export function formatTimeout(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60000);
  const seconds = Math.floor((milliseconds % 60000) / 1000);

  if (minutes > 0) {
    let result = `${minutes} minute${minutes > 1 ? 's' : ''}`;
    if (seconds > 0) {
      result += ` ${seconds} second${seconds > 1 ? 's' : ''}`;
    }
    return result;
  } else {
    return `${seconds} second${seconds > 1 ? 's' : ''}`;
  }
}
