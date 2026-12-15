//! Per-strategy, owner-controlled SPL-token vault. Market predicates are evaluated
//! off-chain; this program enforces immutable spending and custody boundaries.
use solana_program::{
    account_info::AccountInfo,
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    program_pack::Pack,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::{instruction as system, program as system_program};
use spl_token_interface::{
    instruction as token,
    state::{Account as TokenAccount, AccountState, Mint},
};

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

pub const STATE_LEN: usize = 306;
pub const MAGIC: &[u8; 8] = b"OSKRVLT1";
pub const USDC: Pubkey = solana_program::pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const WSOL: Pubkey = solana_program::pubkey!("So11111111111111111111111111111111111111112");
pub const JUPITER: Pubkey = solana_program::pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
pub const ASSOCIATED: Pubkey =
    solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN_2022: Pubkey = solana_program::pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const BUY: u8 = 1;
const SELL: u8 = 2;
const FROZEN: u8 = 4;
const REVOKED: u8 = 8;
const ROUTE: [u8; 8] = [229, 23, 203, 151, 122, 227, 173, 42];
const SHARED_ROUTE: [u8; 8] = [193, 32, 155, 51, 65, 214, 156, 129];
const ROUTE_V2: [u8; 8] = [187, 100, 250, 204, 49, 196, 175, 20];
const SHARED_ROUTE_V2: [u8; 8] = [209, 152, 83, 147, 124, 254, 216, 233];

#[repr(u32)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VaultError {
    InvalidPolicy = 1,
    WrongAuthority,
    BudgetExceeded,
    Revoked,
    Frozen,
    Expired,
    Nonce,
    WrongToken,
    InvalidRoute,
    Settlement,
    TooManyAccounts,
    OutputFloor,
}
impl From<VaultError> for ProgramError {
    fn from(value: VaultError) -> Self {
        Self::Custom(value as u32)
    }
}
fn require(value: bool, error: VaultError) -> ProgramResult {
    if value {
        Ok(())
    } else {
        Err(error.into())
    }
}
fn u64_at(bytes: &[u8], offset: usize) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(
        bytes
            .get(offset..offset + 8)
            .ok_or(ProgramError::InvalidInstructionData)?
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    ))
}
fn key_at(bytes: &[u8], offset: usize) -> Result<Pubkey, ProgramError> {
    Ok(Pubkey::new_from_array(
        bytes
            .get(offset..offset + 32)
            .ok_or(ProgramError::InvalidAccountData)?
            .try_into()
            .map_err(|_| ProgramError::InvalidAccountData)?,
    ))
}
fn put_u64(bytes: &mut [u8], offset: usize, value: u64) {
    bytes[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
}
fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            owner.as_ref(),
            spl_token_interface::ID.as_ref(),
            mint.as_ref(),
        ],
        &ASSOCIATED,
    )
    .0
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub bump: u8,
    pub flags: u8,
    pub id: [u8; 16],
    pub owner: Pubkey,
    pub delegate: Pubkey,
    pub asset_mint: Pubkey,
    pub base_account: Pubkey,
    pub asset_account: Pubkey,
    pub policy_hash: [u8; 32],
    pub buy_budget: u64,
    pub buy_spent: u64,
    pub max_buy: u64,
    pub sell_budget: u64,
    pub sell_spent: u64,
    pub max_sell: u64,
    pub expires_at: u64,
    pub next_nonce: u64,
    pub min_buy_rate: u64,
    pub min_sell_rate: u64,
    pub last_slot: u64,
}
impl Policy {
    pub fn decode(data: &[u8]) -> Result<Self, ProgramError> {
        require(
            data.len() == STATE_LEN && data.get(..8) == Some(MAGIC.as_slice()),
            VaultError::InvalidPolicy,
        )?;
        let id = data[10..26]
            .try_into()
            .map_err(|_| ProgramError::InvalidAccountData)?;
        let policy_hash = data[186..218]
            .try_into()
            .map_err(|_| ProgramError::InvalidAccountData)?;
        require(data[9] & !15 == 0, VaultError::InvalidPolicy)?;
        Ok(Self {
            bump: data[8],
            flags: data[9],
            id,
            owner: key_at(data, 26)?,
            delegate: key_at(data, 58)?,
            asset_mint: key_at(data, 90)?,
            base_account: key_at(data, 122)?,
            asset_account: key_at(data, 154)?,
            policy_hash,
            buy_budget: u64_at(data, 218)?,
            buy_spent: u64_at(data, 226)?,
            max_buy: u64_at(data, 234)?,
            sell_budget: u64_at(data, 242)?,
            sell_spent: u64_at(data, 250)?,
            max_sell: u64_at(data, 258)?,
            expires_at: u64_at(data, 266)?,
            next_nonce: u64_at(data, 274)?,
            min_buy_rate: u64_at(data, 282)?,
            min_sell_rate: u64_at(data, 290)?,
            last_slot: u64_at(data, 298)?,
        })
    }
    pub fn encode(&self, data: &mut [u8]) -> ProgramResult {
        require(data.len() == STATE_LEN, VaultError::InvalidPolicy)?;
        data[..8].copy_from_slice(MAGIC);
        data[8] = self.bump;
        data[9] = self.flags;
        data[10..26].copy_from_slice(&self.id);
        for (offset, key) in [
            (26, &self.owner),
            (58, &self.delegate),
            (90, &self.asset_mint),
            (122, &self.base_account),
            (154, &self.asset_account),
        ] {
            data[offset..offset + 32].copy_from_slice(key.as_ref());
        }
        data[186..218].copy_from_slice(&self.policy_hash);
        for (offset, value) in [
            (218, self.buy_budget),
            (226, self.buy_spent),
            (234, self.max_buy),
            (242, self.sell_budget),
            (250, self.sell_spent),
            (258, self.max_sell),
            (266, self.expires_at),
            (274, self.next_nonce),
            (282, self.min_buy_rate),
            (290, self.min_sell_rate),
            (298, self.last_slot),
        ] {
            put_u64(data, offset, value);
        }
        Ok(())
    }
    pub fn validate_trade(
        &self,
        delegate: &Pubkey,
        buy: bool,
        amount: u64,
        min_out: u64,
        nonce: u64,
        valid_until: u64,
        clock: &Clock,
    ) -> ProgramResult {
        require(*delegate == self.delegate, VaultError::WrongAuthority)?;
        require(self.flags & REVOKED == 0, VaultError::Revoked)?;
        require(self.flags & FROZEN == 0, VaultError::Frozen)?;
        require(
            self.expires_at == 0
                || (clock.unix_timestamp >= 0 && (clock.unix_timestamp as u64) < self.expires_at),
            VaultError::Expired,
        )?;
        require(
            nonce == self.next_nonce && self.next_nonce < u64::MAX && clock.slot >= self.last_slot,
            VaultError::Nonce,
        )?;
        require(
            valid_until >= clock.slot && valid_until.saturating_sub(clock.slot) <= 150,
            VaultError::Expired,
        )?;
        require(amount > 0 && min_out > 0, VaultError::OutputFloor)?;
        let (permission, budget, spent, cap, rate) = if buy {
            (
                BUY,
                self.buy_budget,
                self.buy_spent,
                self.max_buy,
                self.min_buy_rate,
            )
        } else {
            (
                SELL,
                self.sell_budget,
                self.sell_spent,
                self.max_sell,
                self.min_sell_rate,
            )
        };
        require(self.flags & permission != 0, VaultError::WrongAuthority)?;
        require(
            amount <= cap
                && spent
                    .checked_add(amount)
                    .is_some_and(|total| total <= budget),
            VaultError::BudgetExceeded,
        )?;
        let floor = ((amount as u128)
            .checked_mul(rate as u128)
            .ok_or(VaultError::OutputFloor)?
            + 999_999_999)
            / 1_000_000_000;
        require(min_out as u128 >= floor, VaultError::OutputFloor)
    }
}
fn policy(program: &Pubkey, vault: &AccountInfo) -> Result<Policy, ProgramError> {
    require(vault.owner == program, VaultError::InvalidPolicy)?;
    let policy = Policy::decode(&vault.try_borrow_data()?)?;
    let expected = Pubkey::create_program_address(
        &[
            b"strategy",
            policy.owner.as_ref(),
            &policy.id,
            &[policy.bump],
        ],
        program,
    )
    .map_err(|_| VaultError::InvalidPolicy)?;
    require(expected == *vault.key, VaultError::InvalidPolicy)?;
    require(
        policy.base_account == ata(vault.key, &USDC)
            && policy.asset_account == ata(vault.key, &policy.asset_mint),
        VaultError::InvalidPolicy,
    )?;
    Ok(policy)
}
fn owned_token_account(
    info: &AccountInfo,
    authority: &Pubkey,
    mint: &Pubkey,
) -> Result<TokenAccount, ProgramError> {
    require(
        info.owner == &spl_token_interface::ID,
        VaultError::WrongToken,
    )?;
    let token = TokenAccount::unpack(&info.try_borrow_data()?)?;
    require(
        token.owner == *authority
            && token.mint == *mint
            && token.state == AccountState::Initialized,
        VaultError::WrongToken,
    )?;
    require(
        if *mint == WSOL {
            token.is_native.is_some()
        } else {
            token.is_native.is_none()
        },
        VaultError::WrongToken,
    )?;
    Ok(token)
}
fn token_account(
    info: &AccountInfo,
    authority: &Pubkey,
    mint: &Pubkey,
) -> Result<TokenAccount, ProgramError> {
    let token = owned_token_account(info, authority, mint)?;
    require(
        token.delegate.is_none() && token.close_authority.is_none(),
        VaultError::WrongToken,
    )?;
    Ok(token)
}
fn check_lamports(
    before_amount: u64,
    after_amount: u64,
    before_lamports: u64,
    after_lamports: u64,
    native: bool,
) -> ProgramResult {
    if native {
        require(
            (before_lamports as i128 - after_lamports as i128)
                == (before_amount as i128 - after_amount as i128),
            VaultError::Settlement,
        )
    } else {
        require(before_lamports == after_lamports, VaultError::Settlement)
    }
}

pub fn process_instruction(
    program: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    match data.first() {
        Some(0) => initialize(program, accounts, data),
        Some(1) => trade(program, accounts, data),
        Some(2) | Some(3) => control(program, accounts, data),
        Some(4) => withdraw(program, accounts, data),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
fn initialize(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    require(
        accounts.len() == 4 && data.len() == 170,
        VaultError::InvalidPolicy,
    )?;
    let (owner, vault, mint, sys) = (&accounts[0], &accounts[1], &accounts[2], &accounts[3]);
    require(
        owner.is_signer && owner.is_writable && vault.is_writable,
        VaultError::WrongAuthority,
    )?;
    require(
        sys.key == &system_program::ID && sys.executable,
        VaultError::InvalidPolicy,
    )?;
    let id: [u8; 16] = data[1..17]
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let delegate = key_at(data, 17)?;
    let asset_mint = key_at(data, 49)?;
    require(
        delegate != Pubkey::default()
            && asset_mint != USDC
            && mint.key == &asset_mint
            && mint.owner == &spl_token_interface::ID,
        VaultError::WrongToken,
    )?;
    Mint::unpack(&mint.try_borrow_data()?)?;
    let (expected, bump) =
        Pubkey::find_program_address(&[b"strategy", owner.key.as_ref(), &id], program);
    require(
        expected == *vault.key && vault.owner == &system_program::ID && vault.data_is_empty(),
        VaultError::InvalidPolicy,
    )?;
    let flags = data[113];
    require(flags > 0 && flags & !3 == 0, VaultError::InvalidPolicy)?;
    let buy_budget = u64_at(data, 114)?;
    let max_buy = u64_at(data, 122)?;
    let sell_budget = u64_at(data, 130)?;
    let max_sell = u64_at(data, 138)?;
    require(
        flags & BUY == 0 || (buy_budget > 0 && max_buy > 0 && max_buy <= buy_budget),
        VaultError::InvalidPolicy,
    )?;
    require(
        flags & SELL == 0 || (sell_budget > 0 && max_sell > 0 && max_sell <= sell_budget),
        VaultError::InvalidPolicy,
    )?;
    let expires_at = u64_at(data, 146)?;
    require(
        expires_at == 0
            || (Clock::get()?.unix_timestamp >= 0
                && expires_at > Clock::get()?.unix_timestamp as u64),
        VaultError::Expired,
    )?;
    let rent = Rent::get()?.minimum_balance(STATE_LEN);
    let seeds: &[&[u8]] = &[b"strategy", owner.key.as_ref(), &id, &[bump]];
    // A dust transfer to the PDA cannot prevent the owner from initialising it.
    if vault.lamports() == 0 {
        invoke_signed(
            &system::create_account(owner.key, vault.key, rent, STATE_LEN as u64, program),
            &[owner.clone(), vault.clone(), sys.clone()],
            &[seeds],
        )?;
    } else {
        if vault.lamports() < rent {
            invoke(
                &system::transfer(owner.key, vault.key, rent - vault.lamports()),
                &[owner.clone(), vault.clone(), sys.clone()],
            )?;
        }
        invoke_signed(
            &system::allocate(vault.key, STATE_LEN as u64),
            &[vault.clone(), sys.clone()],
            &[seeds],
        )?;
        invoke_signed(
            &system::assign(vault.key, program),
            &[vault.clone(), sys.clone()],
            &[seeds],
        )?;
    }
    Policy {
        bump,
        flags,
        id,
        owner: *owner.key,
        delegate,
        asset_mint,
        base_account: ata(vault.key, &USDC),
        asset_account: ata(vault.key, &asset_mint),
        policy_hash: data[81..113]
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
        buy_budget,
        buy_spent: 0,
        max_buy,
        sell_budget,
        sell_spent: 0,
        max_sell,
        expires_at,
        next_nonce: 0,
        min_buy_rate: u64_at(data, 154)?,
        min_sell_rate: u64_at(data, 162)?,
        last_slot: 0,
    }
    .encode(&mut vault.try_borrow_mut_data()?)
}
fn control(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    require(accounts.len() == 2, VaultError::InvalidPolicy)?;
    let owner = &accounts[0];
    let vault = &accounts[1];
    let mut policy = policy(program, vault)?;
    require(
        owner.is_signer && *owner.key == policy.owner && vault.is_writable,
        VaultError::WrongAuthority,
    )?;
    match data {
        [2, 0] => {
            require(policy.flags & REVOKED == 0, VaultError::Revoked)?;
            policy.flags &= !FROZEN;
        }
        [2, 1] => policy.flags |= FROZEN,
        [3] => policy.flags |= REVOKED,
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    policy.encode(&mut vault.try_borrow_mut_data()?)
}
fn withdraw(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    require(
        accounts.len() == 5 && data.len() == 10 && data[1] <= 1,
        VaultError::InvalidPolicy,
    )?;
    let (owner, vault, source, destination, token_program) = (
        &accounts[0],
        &accounts[1],
        &accounts[2],
        &accounts[3],
        &accounts[4],
    );
    let policy = policy(program, vault)?;
    require(
        owner.is_signer && *owner.key == policy.owner,
        VaultError::WrongAuthority,
    )?;
    require(
        token_program.key == &spl_token_interface::ID && token_program.executable,
        VaultError::WrongToken,
    )?;
    let mint = if data[1] == 0 {
        USDC
    } else {
        policy.asset_mint
    };
    require(
        *source.key == ata(vault.key, &mint)
            && *destination.key == ata(owner.key, &mint)
            && source.is_writable
            && destination.is_writable,
        VaultError::WrongToken,
    )?;
    token_account(source, vault.key, &mint)?;
    // Recipient ATAs may already have owner-authorised delegates or close
    // authorities. Those permissions do not prevent receiving tokens, and an
    // external close authority may not be removable by the token owner. Apply
    // exclusive custody checks only to the vault source, preserving direct
    // owner recovery into a valid canonical ATA.
    owned_token_account(destination, owner.key, &mint)?;
    let amount = u64_at(data, 2)?;
    require(amount > 0, VaultError::WrongToken)?;
    let seeds: &[&[u8]] = &[
        b"strategy",
        policy.owner.as_ref(),
        &policy.id,
        &[policy.bump],
    ];
    invoke_signed(
        &token::transfer(
            &spl_token_interface::ID,
            source.key,
            destination.key,
            vault.key,
            &[],
            amount,
        )?,
        &[
            source.clone(),
            destination.clone(),
            vault.clone(),
            token_program.clone(),
        ],
        &[seeds],
    )
}
fn trade(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    require(
        accounts.len() >= 5 && data.len() >= 38 && data[1] <= 1,
        VaultError::InvalidRoute,
    )?;
    let (delegate, vault, base, asset, jupiter) = (
        &accounts[0],
        &accounts[1],
        &accounts[2],
        &accounts[3],
        &accounts[4],
    );
    let mut policy = policy(program, vault)?;
    require(
        delegate.is_signer && vault.is_writable && base.is_writable && asset.is_writable,
        VaultError::WrongAuthority,
    )?;
    require(
        jupiter.key == &JUPITER && jupiter.executable,
        VaultError::InvalidRoute,
    )?;
    require(
        base.key == &policy.base_account && asset.key == &policy.asset_account,
        VaultError::WrongToken,
    )?;
    let buy = data[1] == 0;
    let amount = u64_at(data, 2)?;
    let min_out = u64_at(data, 10)?;
    let clock = Clock::get()?;
    policy.validate_trade(
        delegate.key,
        buy,
        amount,
        min_out,
        u64_at(data, 18)?,
        u64_at(data, 26)?,
        &clock,
    )?;
    let count = u16::from_le_bytes(
        data.get(34..36)
            .ok_or(ProgramError::InvalidInstructionData)?
            .try_into()
            .unwrap(),
    ) as usize;
    require(
        count <= 96 && accounts.len() == count + 5,
        VaultError::TooManyAccounts,
    )?;
    let flags = data
        .get(36..36 + count)
        .ok_or(ProgramError::InvalidInstructionData)?;
    let len_at = 36 + count;
    let route_len = u16::from_le_bytes(
        data.get(len_at..len_at + 2)
            .ok_or(ProgramError::InvalidInstructionData)?
            .try_into()
            .unwrap(),
    ) as usize;
    let route_data = data
        .get(len_at + 2..)
        .ok_or(ProgramError::InvalidInstructionData)?;
    require(
        route_data.len() == route_len
            && route_len >= 8
            && route_len <= 4096
            && ([ROUTE, SHARED_ROUTE, ROUTE_V2, SHARED_ROUTE_V2]
                .iter()
                .any(|allowed| route_data[..8] == *allowed)),
        VaultError::InvalidRoute,
    )?;
    let before_base = token_account(base, vault.key, &USDC)?;
    let before_asset = token_account(asset, vault.key, &policy.asset_mint)?;
    let base_lamports = base.lamports();
    let asset_lamports = asset.lamports();
    let vault_lamports = vault.lamports();
    let mut metas = Vec::with_capacity(count);
    let mut signer_present = false;
    let mut base_present = false;
    let mut asset_present = false;
    for (info, flag) in accounts[5..].iter().zip(flags.iter()) {
        require(*flag & !3 == 0, VaultError::InvalidRoute)?;
        let signing = flag & 2 != 0;
        let mut writing = flag & 1 != 0;
        require(
            !signing || info.key == vault.key,
            VaultError::WrongAuthority,
        )?;
        if info.key == vault.key {
            require(!writing, VaultError::InvalidRoute)?;
            signer_present |= signing;
        }
        if info.key == base.key {
            base_present = true;
            writing = true;
        }
        if info.key == asset.key {
            asset_present = true;
            writing = true;
        }
        require(
            !writing || (*info.key != policy.owner && *info.key != policy.delegate),
            VaultError::InvalidRoute,
        )?;
        require(!writing || info.is_writable, VaultError::InvalidRoute)?;
        require(
            !writing || info.owner != &TOKEN_2022,
            VaultError::WrongToken,
        )?;
        if writing
            && info.owner == &spl_token_interface::ID
            && info.key != base.key
            && info.key != asset.key
        {
            if let Ok(token) = TokenAccount::unpack(&info.try_borrow_data()?) {
                require(
                    token.owner != *vault.key
                        && !token.delegate.contains(vault.key)
                        && !token.close_authority.contains(vault.key),
                    VaultError::WrongToken,
                )?;
            }
        }
        metas.push(if writing {
            AccountMeta::new(*info.key, signing)
        } else {
            AccountMeta::new_readonly(*info.key, signing)
        });
    }
    require(
        signer_present && base_present && asset_present,
        VaultError::InvalidRoute,
    )?;
    let instruction = Instruction {
        program_id: JUPITER,
        accounts: metas,
        data: route_data.to_vec(),
    };
    let mut infos = accounts[5..].to_vec();
    infos.push(jupiter.clone());
    let seeds: &[&[u8]] = &[
        b"strategy",
        policy.owner.as_ref(),
        &policy.id,
        &[policy.bump],
    ];
    invoke_signed(&instruction, &infos, &[seeds])?;
    let after_base = token_account(base, vault.key, &USDC)?;
    let after_asset = token_account(asset, vault.key, &policy.asset_mint)?;
    let (before_input, after_input, before_output, after_output) = if buy {
        (
            before_base.amount,
            after_base.amount,
            before_asset.amount,
            after_asset.amount,
        )
    } else {
        (
            before_asset.amount,
            after_asset.amount,
            before_base.amount,
            after_base.amount,
        )
    };
    require(
        before_input.checked_sub(after_input) == Some(amount)
            && after_output
                .checked_sub(before_output)
                .is_some_and(|output| output >= min_out),
        VaultError::Settlement,
    )?;
    require(vault.lamports() == vault_lamports, VaultError::Settlement)?;
    check_lamports(
        before_base.amount,
        after_base.amount,
        base_lamports,
        base.lamports(),
        false,
    )?;
    check_lamports(
        before_asset.amount,
        after_asset.amount,
        asset_lamports,
        asset.lamports(),
        policy.asset_mint == WSOL,
    )?;
    if buy {
        policy.buy_spent = policy
            .buy_spent
            .checked_add(amount)
            .ok_or(VaultError::BudgetExceeded)?;
    } else {
        policy.sell_spent = policy
            .sell_spent
            .checked_add(amount)
            .ok_or(VaultError::BudgetExceeded)?;
    }
    policy.next_nonce = policy.next_nonce.checked_add(1).ok_or(VaultError::Nonce)?;
    policy.last_slot = clock.slot;
    policy.encode(&mut vault.try_borrow_mut_data()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_program::program_stubs::{set_syscall_stubs, SyscallStubs};
    use std::sync::{Mutex, MutexGuard};
    static RUNTIME: Mutex<()> = Mutex::new(());

    struct MockRuntime {
        debit: u64,
        credit: u64,
    }
    impl SyscallStubs for MockRuntime {
        fn sol_get_clock_sysvar(&self, ptr: *mut u8) -> u64 {
            unsafe {
                (ptr as *mut Clock).write(Clock {
                    slot: 100,
                    unix_timestamp: 1_000,
                    ..Clock::default()
                });
            }
            0
        }
        fn sol_invoke_signed(
            &self,
            instruction: &Instruction,
            infos: &[AccountInfo],
            seeds: &[&[&[u8]]],
        ) -> ProgramResult {
            assert_eq!(seeds.len(), 1);
            let authority =
                Pubkey::create_program_address(seeds[0], &Pubkey::new_from_array([42; 32]))
                    .unwrap();
            if instruction.program_id == JUPITER {
                assert_eq!(instruction.accounts[0].pubkey, authority);
                assert!(instruction.accounts[0].is_signer);
                assert!(!instruction.accounts[0].is_writable);
                let mut source = TokenAccount::unpack(&infos[1].try_borrow_data()?)?;
                let mut target = TokenAccount::unpack(&infos[2].try_borrow_data()?)?;
                source.amount = source
                    .amount
                    .checked_sub(self.debit)
                    .ok_or(ProgramError::InsufficientFunds)?;
                target.amount = target
                    .amount
                    .checked_add(self.credit)
                    .ok_or(ProgramError::ArithmeticOverflow)?;
                TokenAccount::pack(source, &mut infos[1].try_borrow_mut_data()?)?;
                TokenAccount::pack(target, &mut infos[2].try_borrow_mut_data()?)?;
                Ok(())
            } else if instruction.program_id == spl_token_interface::ID {
                require(
                    instruction.accounts[2].pubkey == authority,
                    VaultError::WrongAuthority,
                )?;
                let amount = match token::TokenInstruction::unpack(&instruction.data)? {
                    token::TokenInstruction::Transfer { amount } => amount,
                    _ => return Err(ProgramError::InvalidInstructionData),
                };
                let mut source = TokenAccount::unpack(&infos[0].try_borrow_data()?)?;
                let mut target = TokenAccount::unpack(&infos[1].try_borrow_data()?)?;
                source.amount = source
                    .amount
                    .checked_sub(amount)
                    .ok_or(ProgramError::InsufficientFunds)?;
                target.amount = target
                    .amount
                    .checked_add(amount)
                    .ok_or(ProgramError::ArithmeticOverflow)?;
                TokenAccount::pack(source, &mut infos[0].try_borrow_mut_data()?)?;
                TokenAccount::pack(target, &mut infos[1].try_borrow_mut_data()?)
            } else {
                Err(ProgramError::IncorrectProgramId)
            }
        }
    }
    fn runtime(debit: u64, credit: u64) -> MutexGuard<'static, ()> {
        let lock = RUNTIME.lock().unwrap_or_else(|error| error.into_inner());
        set_syscall_stubs(Box::new(MockRuntime { debit, credit }));
        lock
    }
    fn info(
        key: Pubkey,
        owner: Pubkey,
        data: Vec<u8>,
        signer: bool,
        writable: bool,
        executable: bool,
    ) -> AccountInfo<'static> {
        AccountInfo::new(
            Box::leak(Box::new(key)),
            signer,
            writable,
            Box::leak(Box::new(2_000_000)),
            Box::leak(data.into_boxed_slice()),
            Box::leak(Box::new(owner)),
            executable,
        )
    }
    fn token_bytes(owner: Pubkey, mint: Pubkey, amount: u64) -> Vec<u8> {
        let mut bytes = vec![0; TokenAccount::LEN];
        TokenAccount::pack(
            TokenAccount {
                mint,
                owner,
                amount,
                delegate: Default::default(),
                state: AccountState::Initialized,
                is_native: Default::default(),
                delegated_amount: 0,
                close_authority: Default::default(),
            },
            &mut bytes,
        )
        .unwrap();
        bytes
    }
    struct Fixture {
        program: Pubkey,
        owner: AccountInfo<'static>,
        delegate: AccountInfo<'static>,
        vault: AccountInfo<'static>,
        base: AccountInfo<'static>,
        asset: AccountInfo<'static>,
        jupiter: AccountInfo<'static>,
        policy: Policy,
    }
    fn fixture() -> Fixture {
        let program = Pubkey::new_from_array([42; 32]);
        let owner = Pubkey::new_unique();
        let delegate = Pubkey::new_unique();
        let id = [7; 16];
        let mint = Pubkey::new_unique();
        let (vault, bump) =
            Pubkey::find_program_address(&[b"strategy", owner.as_ref(), &id], &program);
        let policy = Policy {
            bump,
            flags: BUY | SELL,
            id,
            owner,
            delegate,
            asset_mint: mint,
            base_account: ata(&vault, &USDC),
            asset_account: ata(&vault, &mint),
            policy_hash: [9; 32],
            buy_budget: 100,
            buy_spent: 0,
            max_buy: 50,
            sell_budget: 1000,
            sell_spent: 0,
            max_sell: 100,
            expires_at: 0,
            next_nonce: 0,
            min_buy_rate: 0,
            min_sell_rate: 0,
            last_slot: 0,
        };
        let mut bytes = vec![0; STATE_LEN];
        policy.encode(&mut bytes).unwrap();
        Fixture {
            program,
            owner: info(owner, system_program::ID, vec![], true, false, false),
            delegate: info(delegate, system_program::ID, vec![], true, false, false),
            vault: info(vault, program, bytes, false, true, false),
            base: info(
                policy.base_account,
                spl_token_interface::ID,
                token_bytes(vault, USDC, 1000),
                false,
                true,
                false,
            ),
            asset: info(
                policy.asset_account,
                spl_token_interface::ID,
                token_bytes(vault, mint, 1000),
                false,
                true,
                false,
            ),
            jupiter: info(JUPITER, system_program::ID, vec![], false, false, true),
            policy,
        }
    }
    fn trade_data(buy: bool, amount: u64, minout: u64, nonce: u64, flags: &[u8]) -> Vec<u8> {
        let mut bytes = vec![1, if buy { 0 } else { 1 }];
        for value in [amount, minout, nonce, 150] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes.extend_from_slice(&(flags.len() as u16).to_le_bytes());
        bytes.extend_from_slice(flags);
        bytes.extend_from_slice(&8u16.to_le_bytes());
        bytes.extend_from_slice(&ROUTE);
        bytes
    }
    impl Fixture {
        fn route(&self, buy: bool) -> Vec<AccountInfo<'static>> {
            let (input, output) = if buy {
                (&self.base, &self.asset)
            } else {
                (&self.asset, &self.base)
            };
            vec![
                self.delegate.clone(),
                self.vault.clone(),
                self.base.clone(),
                self.asset.clone(),
                self.jupiter.clone(),
                self.vault.clone(),
                input.clone(),
                output.clone(),
            ]
        }
    }
    fn error(value: VaultError) -> ProgramError {
        value.into()
    }
    fn clock() -> Clock {
        Clock {
            slot: 100,
            unix_timestamp: 1000,
            ..Clock::default()
        }
    }

    #[test]
    fn matches_the_typescript_shared_policy_and_pda_fixture() {
        let hex = include_str!("../fixtures/policy-v1.hex").trim();
        let bytes: Vec<u8> = hex
            .as_bytes()
            .chunks_exact(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect();
        let decoded = Policy::decode(&bytes).unwrap();
        assert_eq!(decoded.owner, Pubkey::new_from_array([1; 32]));
        assert_eq!(decoded.delegate, Pubkey::new_from_array([2; 32]));
        assert_eq!(decoded.asset_mint, Pubkey::new_from_array([3; 32]));
        assert_eq!(
            decoded.id,
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
        );
        let (vault, bump) = Pubkey::find_program_address(
            &[b"strategy", decoded.owner.as_ref(), &decoded.id],
            &Pubkey::new_from_array([42; 32]),
        );
        assert_eq!(bump, decoded.bump);
        assert_eq!(decoded.base_account, ata(&vault, &USDC));
        assert_eq!(decoded.asset_account, ata(&vault, &decoded.asset_mint));
        assert_eq!(decoded.buy_budget, 100_000_000);
        assert_eq!(decoded.max_buy, 1_000_000);
        assert_eq!(decoded.sell_budget, 1000);
        assert_eq!(decoded.max_sell, 100);
        let mut encoded = vec![0; STATE_LEN];
        decoded.encode(&mut encoded).unwrap();
        assert_eq!(encoded, bytes);
    }

    #[test]
    fn round_trip_preserves_every_policy_field_and_wire_offsets() {
        let f = fixture();
        let mut bytes = vec![0; STATE_LEN];
        f.policy.encode(&mut bytes).unwrap();
        assert_eq!(Policy::decode(&bytes).unwrap(), f.policy);
        assert_eq!(&bytes[..8], b"OSKRVLT1");
        assert_eq!(u64_at(&bytes, 218).unwrap(), 100);
        assert_eq!(key_at(&bytes, 26).unwrap(), f.policy.owner);
        assert!(Policy::decode(&bytes[..305]).is_err());
        bytes[9] = 255;
        assert!(Policy::decode(&bytes).is_err());
    }
    #[test]
    fn no_expiry_policy_remains_usable_years_later_within_its_budget() {
        let p = fixture().policy;
        let mut later = clock();
        later.unix_timestamp = 4_000_000_000;
        assert!(p
            .validate_trade(&p.delegate, true, 10, 1, 0, 150, &later)
            .is_ok());
        let mut expired = p.clone();
        expired.expires_at = 1000;
        assert_eq!(
            expired.validate_trade(&p.delegate, true, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::Expired))
        );
    }
    #[test]
    fn enforces_cumulative_and_per_trade_caps_for_buys_and_sells_without_overflow() {
        let mut p = fixture().policy;
        assert_eq!(
            p.validate_trade(&p.delegate, true, 51, 1, 0, 150, &clock()),
            Err(error(VaultError::BudgetExceeded))
        );
        p.buy_spent = 95;
        assert_eq!(
            p.validate_trade(&p.delegate, true, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::BudgetExceeded))
        );
        p.buy_spent = u64::MAX;
        assert_eq!(
            p.validate_trade(&p.delegate, true, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::BudgetExceeded))
        );
        p.sell_spent = 995;
        assert_eq!(
            p.validate_trade(&p.delegate, false, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::BudgetExceeded))
        );
    }
    #[test]
    fn rejects_wrong_delegate_replay_and_distant_or_expired_slot_deadlines() {
        let mut p = fixture().policy;
        assert_eq!(
            p.validate_trade(&Pubkey::new_unique(), true, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::WrongAuthority))
        );
        p.next_nonce = 1;
        assert_eq!(
            p.validate_trade(&p.delegate, true, 10, 1, 0, 150, &clock()),
            Err(error(VaultError::Nonce))
        );
        for slot in [99, 251] {
            assert_eq!(
                p.validate_trade(&p.delegate, true, 10, 1, 1, slot, &clock()),
                Err(error(VaultError::Expired))
            );
        }
    }
    #[test]
    fn owner_minimum_rate_is_checked_without_rounding_down_or_overflow() {
        let mut p = fixture().policy;
        p.min_buy_rate = 1_000_000_001;
        assert_eq!(
            p.validate_trade(&p.delegate, true, 10, 10, 0, 150, &clock()),
            Err(error(VaultError::OutputFloor))
        );
        assert!(p
            .validate_trade(&p.delegate, true, 10, 11, 0, 150, &clock())
            .is_ok());
        p.max_buy = u64::MAX;
        p.buy_budget = u64::MAX;
        p.min_buy_rate = u64::MAX;
        assert_eq!(
            p.validate_trade(&p.delegate, true, u64::MAX, u64::MAX, 0, 150, &clock()),
            Err(error(VaultError::OutputFloor))
        );
    }

    // Deterministic test data only; no wallet or cryptographic randomness.
    fn next_reference_value(seed: &mut u64) -> u64 {
        *seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        *seed
    }

    #[test]
    fn rate_checks_match_an_independent_integer_inequality_across_boundaries() {
        let mut p = fixture().policy;
        p.buy_budget = u64::MAX;
        p.sell_budget = u64::MAX;
        p.max_buy = u64::MAX;
        p.max_sell = u64::MAX;
        let edges = [
            0,
            1,
            999_999_999,
            1_000_000_000,
            1_000_000_001,
            u64::MAX - 1,
            u64::MAX,
        ];
        let mut cases = 0;
        let mut check = |amount: u64, rate: u64, min_out: u64| {
            p.min_buy_rate = rate;
            p.min_sell_rate = rate;
            // Compare cross-products instead of reproducing the implementation's
            // ceiling division. Both products fit within u128 for u64 operands.
            let expected = amount > 0
                && min_out > 0
                && (min_out as u128) * 1_000_000_000 >= (amount as u128) * (rate as u128);
            for buy in [true, false] {
                assert_eq!(
                    p.validate_trade(&p.delegate, buy, amount, min_out, 0, 150, &clock())
                        .is_ok(),
                    expected,
                    "rate boundary: buy={buy}, input={amount}, rate={rate}, output={min_out}"
                );
                cases += 1;
            }
        };
        for amount in edges {
            for rate in edges {
                for min_out in edges {
                    check(amount, rate, min_out);
                }
            }
        }
        let mut seed = 0x4f53_4b52_5241_5445;
        for _ in 0..10_000 {
            let amount = next_reference_value(&mut seed);
            let rate = next_reference_value(&mut seed);
            let min_out = next_reference_value(&mut seed);
            check(amount, rate, min_out);
        }
        assert_eq!(cases, 20_686);
    }

    #[test]
    fn budget_checks_match_widened_reference_arithmetic_for_both_directions() {
        let mut p = fixture().policy;
        let edges = [0, 1, 2, 50, 100, u64::MAX - 1, u64::MAX];
        let mut cases = 0;
        let mut check = |amount: u64, spent: u64, budget: u64, cap: u64| {
            p.buy_spent = spent;
            p.sell_spent = spent;
            p.buy_budget = budget;
            p.sell_budget = budget;
            p.max_buy = cap;
            p.max_sell = cap;
            let expected =
                amount > 0 && amount <= cap && (spent as u128) + (amount as u128) <= budget as u128;
            for buy in [true, false] {
                assert_eq!(
                    p.validate_trade(&p.delegate, buy, amount, 1, 0, 150, &clock()).is_ok(),
                    expected,
                    "budget boundary: buy={buy}, input={amount}, spent={spent}, budget={budget}, cap={cap}"
                );
                cases += 1;
            }
        };
        for amount in edges {
            for spent in edges {
                for budget in edges {
                    for cap in edges {
                        check(amount, spent, budget, cap);
                    }
                }
            }
        }
        let mut seed = 0x4f53_4b52_4341_5053;
        for _ in 0..10_000 {
            let amount = next_reference_value(&mut seed);
            let spent = next_reference_value(&mut seed);
            let budget = next_reference_value(&mut seed);
            let cap = next_reference_value(&mut seed);
            check(amount, spent, budget, cap);
        }
        assert_eq!(cases, 24_802);
    }

    #[test]
    fn accepts_current_exact_in_jupiter_v2_families_and_rejects_unknown_discriminators() {
        for discriminator in [ROUTE_V2, SHARED_ROUTE_V2] {
            let _runtime = runtime(10, 20);
            let f = fixture();
            let mut data = trade_data(true, 10, 20, 0, &[2, 1, 1]);
            let start = data.len() - 8;
            data[start..].copy_from_slice(&discriminator);
            assert!(process_instruction(&f.program, &f.route(true), &data).is_ok());
        }
        let _runtime = runtime(10, 20);
        let f = fixture();
        let mut data = trade_data(true, 10, 20, 0, &[2, 1, 1]);
        let start = data.len() - 8;
        data[start..].copy_from_slice(&[42; 8]);
        assert_eq!(
            process_instruction(&f.program, &f.route(true), &data),
            Err(error(VaultError::InvalidRoute))
        );
    }

    #[test]
    fn entrypoint_cpi_trade_records_confirmed_debit_and_nonce_once() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let data = trade_data(true, 10, 20, 0, &[2, 1, 1]);
        assert!(process_instruction(&f.program, &f.route(true), &data).is_ok());
        let policy = Policy::decode(&f.vault.try_borrow_data().unwrap()).unwrap();
        assert_eq!(policy.buy_spent, 10);
        assert_eq!(policy.sell_spent, 0);
        assert_eq!(policy.next_nonce, 1);
        assert_eq!(policy.last_slot, 100);
        assert_eq!(
            process_instruction(&f.program, &f.route(true), &data),
            Err(error(VaultError::Nonce))
        );
    }
    #[test]
    fn entrypoint_rejects_excess_debit_and_insufficient_output_after_cpi() {
        for (debit, credit) in [(11, 20), (10, 19)] {
            let _runtime = runtime(debit, credit);
            let f = fixture();
            let data = trade_data(true, 10, 20, 0, &[2, 1, 1]);
            assert_eq!(
                process_instruction(&f.program, &f.route(true), &data),
                Err(error(VaultError::Settlement))
            );
            assert_eq!(
                Policy::decode(&f.vault.try_borrow_data().unwrap())
                    .unwrap()
                    .next_nonce,
                0
            );
        }
    }
    #[test]
    fn entrypoint_sale_does_not_replenish_the_cumulative_buy_budget() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        assert!(process_instruction(
            &f.program,
            &f.route(false),
            &trade_data(false, 10, 20, 0, &[2, 1, 1])
        )
        .is_ok());
        let p = Policy::decode(&f.vault.try_borrow_data().unwrap()).unwrap();
        assert_eq!(p.sell_spent, 10);
        assert_eq!(p.buy_spent, 0);
    }
    #[test]
    fn only_owner_can_freeze_revoke_and_withdraw_and_revoke_is_irreversible() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        assert_eq!(
            process_instruction(&f.program, &[f.delegate.clone(), f.vault.clone()], &[3]),
            Err(error(VaultError::WrongAuthority))
        );
        assert!(
            process_instruction(&f.program, &[f.owner.clone(), f.vault.clone()], &[2, 1]).is_ok()
        );
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[2, 1, 1])
            ),
            Err(error(VaultError::Frozen))
        );
        assert!(
            process_instruction(&f.program, &[f.owner.clone(), f.vault.clone()], &[2, 0]).is_ok()
        );
        assert!(process_instruction(&f.program, &[f.owner.clone(), f.vault.clone()], &[3]).is_ok());
        assert_eq!(
            process_instruction(&f.program, &[f.owner.clone(), f.vault.clone()], &[2, 0]),
            Err(error(VaultError::Revoked))
        );
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[2, 1, 1])
            ),
            Err(error(VaultError::Revoked))
        );
        let destination = info(
            ata(f.owner.key, &USDC),
            spl_token_interface::ID,
            token_bytes(*f.owner.key, USDC, 0),
            false,
            true,
            false,
        );
        let token = info(
            spl_token_interface::ID,
            system_program::ID,
            vec![],
            false,
            false,
            true,
        );
        let mut data = vec![4, 0];
        data.extend_from_slice(&50u64.to_le_bytes());
        assert_eq!(
            process_instruction(
                &f.program,
                &[
                    f.delegate.clone(),
                    f.vault.clone(),
                    f.base.clone(),
                    destination.clone(),
                    token.clone()
                ],
                &data
            ),
            Err(error(VaultError::WrongAuthority))
        );
        assert!(process_instruction(
            &f.program,
            &[
                f.owner.clone(),
                f.vault.clone(),
                f.base.clone(),
                destination.clone(),
                token
            ],
            &data
        )
        .is_ok());
        assert_eq!(
            TokenAccount::unpack(&destination.try_borrow_data().unwrap())
                .unwrap()
                .amount,
            50
        );
    }
    #[test]
    fn rejects_foreign_router_extra_vault_token_accounts_and_signer_escalation() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let mut route = f.route(true);
        route[4] = info(
            Pubkey::new_unique(),
            system_program::ID,
            vec![],
            false,
            false,
            true,
        );
        assert_eq!(
            process_instruction(&f.program, &route, &trade_data(true, 10, 20, 0, &[2, 1, 1])),
            Err(error(VaultError::InvalidRoute))
        );
        route = f.route(true);
        route.push(info(
            Pubkey::new_unique(),
            spl_token_interface::ID,
            token_bytes(*f.vault.key, Pubkey::new_unique(), 100),
            false,
            true,
            false,
        ));
        assert_eq!(
            process_instruction(
                &f.program,
                &route,
                &trade_data(true, 10, 20, 0, &[2, 1, 1, 1])
            ),
            Err(error(VaultError::WrongToken))
        );
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[2, 3, 1])
            ),
            Err(error(VaultError::WrongAuthority))
        );
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[3, 1, 1])
            ),
            Err(error(VaultError::InvalidRoute))
        );
    }
    #[test]
    fn rejects_wrong_token_authority_and_writable_token2022_route_accounts() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let mut route = f.route(true);
        route.push(info(
            Pubkey::new_unique(),
            TOKEN_2022,
            vec![0; 200],
            false,
            true,
            false,
        ));
        assert_eq!(
            process_instruction(
                &f.program,
                &route,
                &trade_data(true, 10, 20, 0, &[2, 1, 1, 1])
            ),
            Err(error(VaultError::WrongToken))
        );
        let mut bytes = f.base.try_borrow_mut_data().unwrap();
        let mut base = TokenAccount::unpack(&bytes).unwrap();
        base.owner = Pubkey::new_unique();
        TokenAccount::pack(base, &mut bytes).unwrap();
        drop(bytes);
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[2, 1, 1])
            ),
            Err(error(VaultError::WrongToken))
        );
    }
    fn withdraw_data(amount: u64) -> Vec<u8> {
        let mut data = vec![4, 0];
        data.extend_from_slice(&amount.to_le_bytes());
        data
    }
    fn withdraw_accounts(
        f: &Fixture,
        destination: AccountInfo<'static>,
    ) -> Vec<AccountInfo<'static>> {
        vec![
            f.owner.clone(),
            f.vault.clone(),
            f.base.clone(),
            destination,
            info(
                spl_token_interface::ID,
                system_program::ID,
                vec![],
                false,
                false,
                true,
            ),
        ]
    }
    #[test]
    fn owner_withdrawal_accepts_existing_recipient_delegates_and_close_authorities() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let delegate = Pubkey::new_unique();
        let close_authority = Pubkey::new_unique();
        let mut data = token_bytes(*f.owner.key, USDC, 0);
        let mut recipient = TokenAccount::unpack(&data).unwrap();
        recipient.delegate = Some(delegate).into();
        recipient.delegated_amount = 17;
        recipient.close_authority = Some(close_authority).into();
        TokenAccount::pack(recipient, &mut data).unwrap();
        let destination = info(
            ata(f.owner.key, &USDC),
            spl_token_interface::ID,
            data,
            false,
            true,
            false,
        );
        assert!(process_instruction(
            &f.program,
            &withdraw_accounts(&f, destination.clone()),
            &withdraw_data(50)
        )
        .is_ok());
        let recipient = TokenAccount::unpack(&destination.try_borrow_data().unwrap()).unwrap();
        assert_eq!(recipient.amount, 50);
        assert_eq!(recipient.delegate, Some(delegate).into());
        assert_eq!(recipient.delegated_amount, 17);
        assert_eq!(recipient.close_authority, Some(close_authority).into());
    }
    #[test]
    fn owner_withdrawal_rejects_foreign_address_mint_owner_program_and_frozen_recipient() {
        let _runtime = runtime(10, 20);
        for invalid in 0..5 {
            let f = fixture();
            let mut bytes = token_bytes(*f.owner.key, USDC, 0);
            let mut recipient = TokenAccount::unpack(&bytes).unwrap();
            if invalid == 1 {
                recipient.owner = Pubkey::new_unique();
            }
            if invalid == 2 {
                recipient.mint = Pubkey::new_unique();
            }
            if invalid == 4 {
                recipient.state = AccountState::Frozen;
            }
            TokenAccount::pack(recipient, &mut bytes).unwrap();
            let destination = info(
                if invalid == 0 {
                    Pubkey::new_unique()
                } else {
                    ata(f.owner.key, &USDC)
                },
                if invalid == 3 {
                    TOKEN_2022
                } else {
                    spl_token_interface::ID
                },
                bytes,
                false,
                true,
                false,
            );
            assert_eq!(
                process_instruction(
                    &f.program,
                    &withdraw_accounts(&f, destination),
                    &withdraw_data(50)
                ),
                Err(error(VaultError::WrongToken)),
                "recipient case {invalid}"
            );
        }
    }
    #[test]
    fn relaxed_recipient_checks_do_not_relax_vault_source_authority_checks() {
        let _runtime = runtime(10, 20);
        for invalid in 0..3 {
            let f = fixture();
            let mut bytes = f.base.try_borrow_mut_data().unwrap();
            let mut source = TokenAccount::unpack(&bytes).unwrap();
            if invalid == 0 {
                source.delegate = Some(Pubkey::new_unique()).into();
            }
            if invalid == 1 {
                source.close_authority = Some(Pubkey::new_unique()).into();
            }
            if invalid == 2 {
                source.state = AccountState::Frozen;
            }
            TokenAccount::pack(source, &mut bytes).unwrap();
            drop(bytes);
            let destination = info(
                ata(f.owner.key, &USDC),
                spl_token_interface::ID,
                token_bytes(*f.owner.key, USDC, 0),
                false,
                true,
                false,
            );
            assert_eq!(
                process_instruction(
                    &f.program,
                    &withdraw_accounts(&f, destination),
                    &withdraw_data(50)
                ),
                Err(error(VaultError::WrongToken))
            );
            assert_eq!(
                process_instruction(
                    &f.program,
                    &f.route(true),
                    &trade_data(true, 10, 20, 0, &[2, 1, 1])
                ),
                Err(error(VaultError::WrongToken))
            );
        }
    }
    #[test]
    fn rejects_duplicate_vault_writable_aliases_and_owner_or_delegate_route_authority() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let mut route = f.route(true);
        route.push(f.vault.clone());
        assert_eq!(
            process_instruction(
                &f.program,
                &route,
                &trade_data(true, 10, 20, 0, &[2, 1, 1, 1])
            ),
            Err(error(VaultError::InvalidRoute))
        );
        for account in [&f.owner, &f.delegate] {
            for flag in [1, 2, 3] {
                let mut route = f.route(true);
                route.push(account.clone());
                let expected = if flag & 2 != 0 {
                    VaultError::WrongAuthority
                } else {
                    VaultError::InvalidRoute
                };
                assert_eq!(
                    process_instruction(
                        &f.program,
                        &route,
                        &trade_data(true, 10, 20, 0, &[2, 1, 1, flag])
                    ),
                    Err(error(expected))
                );
            }
        }
        assert_eq!(
            process_instruction(
                &f.program,
                &f.route(true),
                &trade_data(true, 10, 20, 0, &[0, 1, 1])
            ),
            Err(error(VaultError::InvalidRoute))
        );
    }
    #[test]
    fn rejects_other_accounts_delegated_to_or_closeable_by_the_vault() {
        let _runtime = runtime(10, 20);
        for close in [false, true] {
            let f = fixture();
            let mut bytes = token_bytes(Pubkey::new_unique(), Pubkey::new_unique(), 100);
            let mut account = TokenAccount::unpack(&bytes).unwrap();
            if close {
                account.close_authority = Some(*f.vault.key).into();
            } else {
                account.delegate = Some(*f.vault.key).into();
            }
            TokenAccount::pack(account, &mut bytes).unwrap();
            let mut route = f.route(true);
            route.push(info(
                Pubkey::new_unique(),
                spl_token_interface::ID,
                bytes,
                false,
                true,
                false,
            ));
            assert_eq!(
                process_instruction(
                    &f.program,
                    &route,
                    &trade_data(true, 10, 20, 0, &[2, 1, 1, 1])
                ),
                Err(error(VaultError::WrongToken))
            );
        }
    }
    #[test]
    fn malformed_trade_payloads_fail_without_panics_or_state_changes() {
        let _runtime = runtime(10, 20);
        let f = fixture();
        let valid = trade_data(true, 10, 20, 0, &[2, 1, 1]);
        for length in 0..valid.len() {
            assert!(process_instruction(&f.program, &f.route(true), &valid[..length]).is_err());
        }
        let mut oversized_count = valid.clone();
        oversized_count[34..36].copy_from_slice(&u16::MAX.to_le_bytes());
        assert_eq!(
            process_instruction(&f.program, &f.route(true), &oversized_count),
            Err(error(VaultError::TooManyAccounts))
        );
        let mut unknown_flag = valid.clone();
        unknown_flag[36] = 4;
        assert_eq!(
            process_instruction(&f.program, &f.route(true), &unknown_flag),
            Err(error(VaultError::InvalidRoute))
        );
        assert_eq!(
            Policy::decode(&f.vault.try_borrow_data().unwrap()).unwrap(),
            f.policy
        );
        assert_eq!(
            TokenAccount::unpack(&f.base.try_borrow_data().unwrap())
                .unwrap()
                .amount,
            1000
        );
    }
    #[test]
    fn enforces_native_rent_conservation_without_denying_wrapped_sol_transfers() {
        assert!(check_lamports(100, 80, 2_000_100, 2_000_080, true).is_ok());
        assert!(check_lamports(100, 120, 2_000_100, 2_000_120, true).is_ok());
        assert_eq!(
            check_lamports(100, 80, 2_000_100, 1_000_080, true),
            Err(error(VaultError::Settlement))
        );
        assert_eq!(
            check_lamports(100, 80, 2_000_100, 2_000_080, false),
            Err(error(VaultError::Settlement))
        );
    }
}
