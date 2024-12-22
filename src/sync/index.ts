import type { TFile } from "obsidian";
import { scryptToBase58Async } from "../utils";
import { filepathToRkey } from "../filepath-to-rkey";

/**
 * Encrypted file metadata to be serialized as CBOR and encrypted with AGE to be included in the file record
 * as an inline byte stream.
 */
export interface FileMetadata {
    vaultName: string;
    filePath: string;
    referencedFilePassphrases?: Record<string, [rkey: string, passphrase: string]>;
    fileLastCreatedOrModified: Date;
}

export interface Vaults {
    vaults: VaultsVault[];
}

export interface VaultsVault {
    name: string;
    rkey: string;
}

export function getPublicFileRkey(file: TFile | { path: string, vaultName: string }): string {
    // lowercase for case-insensitive file naming
    return filepathToRkey('vaultName' in file ? file.vaultName : file.vault.getName(), file.path);
}

export async function getVaultRkey(vaultName: string, passphrase: string) {
    return await scryptToBase58Async(passphrase, vaultName);
}
