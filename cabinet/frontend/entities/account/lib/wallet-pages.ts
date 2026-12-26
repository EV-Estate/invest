// The pages of evinvest.ltd that act on the accounts. The cabinet only opens them: the amount,
// the limits and the second factor are banking's.

import { WALLET_ORIGIN, walletActionUrl } from "@evinvest/banking";

/** The whole wallet, with the accounts of every scope and the permissions given to each. */
export const WALLET_PAGE = `${WALLET_ORIGIN}/wallet`;

/** main ⇄ the invest account, with invest preselected. */
export const transferPage = (): URL | null => walletActionUrl(`${WALLET_PAGE}/move?scope=invest`);

/** Whether a `grant_url` leads to the wallet and nowhere else. It is opened as it came. */
export const isWalletPage = (url: string): boolean => URL.canParse(url) && new URL(url).origin === WALLET_ORIGIN;
