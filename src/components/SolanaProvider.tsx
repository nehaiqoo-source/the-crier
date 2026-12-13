"use client";

// Wraps the app in Solana wallet-adapter context, pinned to devnet. Crier Market
// (the /predict page) is the only consumer of this today, but it's cheap enough
// to wrap the whole app so any future page can use useWallet()/useConnection().
import { useMemo } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { clusterApiUrl } from "@solana/web3.js";

import "@solana/wallet-adapter-react-ui/styles.css";

const DEVNET_ENDPOINT = clusterApiUrl("devnet");

export default function SolanaProvider({ children }: { children: React.ReactNode }) {
  // Phantom is the primary target wallet for Crier Market; the wallet-standard
  // registry picks up any other installed wallet-standard wallet automatically.
  const wallets = useMemo(() => [new PhantomWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={DEVNET_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
