//! Test-only router. Loaded at Jupiter's address only in the isolated local validator.
//! This is not Jupiter, a price model, or a program intended for public deployment.
use solana_program::{
    account_info::AccountInfo,
    entrypoint::ProgramResult,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
};
use spl_token_interface::instruction as token;

solana_program::entrypoint!(process_instruction);

pub fn process_instruction(
    program: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    if accounts.len() != 7 || data.len() != 25 || data[8] > 1 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (vault, base, asset, pool_base, pool_asset, pool_authority, token_program) = (
        &accounts[0],
        &accounts[1],
        &accounts[2],
        &accounts[3],
        &accounts[4],
        &accounts[5],
        &accounts[6],
    );
    if !vault.is_signer || vault.is_writable || token_program.key != &spl_token_interface::ID {
        return Err(ProgramError::InvalidAccountData);
    }
    let (expected, bump) = Pubkey::find_program_address(&[b"pool"], program);
    if pool_authority.key != &expected {
        return Err(ProgramError::InvalidSeeds);
    }
    let debit = u64::from_le_bytes(data[9..17].try_into().unwrap());
    let credit = u64::from_le_bytes(data[17..25].try_into().unwrap());
    let (source, destination, pool_input, pool_output) = if data[8] == 0 {
        (base, asset, pool_base, pool_asset)
    } else {
        (asset, base, pool_asset, pool_base)
    };
    invoke(
        &token::transfer(
            &spl_token_interface::ID,
            source.key,
            pool_input.key,
            vault.key,
            &[],
            debit,
        )?,
        &[
            source.clone(),
            pool_input.clone(),
            vault.clone(),
            token_program.clone(),
        ],
    )?;
    invoke_signed(
        &token::transfer(
            &spl_token_interface::ID,
            pool_output.key,
            destination.key,
            pool_authority.key,
            &[],
            credit,
        )?,
        &[
            pool_output.clone(),
            destination.clone(),
            pool_authority.clone(),
            token_program.clone(),
        ],
        &[&[b"pool", &[bump]]],
    )
}
