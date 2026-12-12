//! RevenueLedger — on-chain settlement record for the pay-per-call Korea data API.
//!
//! The API charges agents in USDC over x402 and the facilitator settles each call on Stellar.
//! That proves a payment happened, but not what the revenue was FOR and not how it is split.
//! This contract adds the accounting layer:
//!
//!   * `record`   — the API operator writes one record per settled call (payer, resource, amount).
//!                  Operator-authenticated, append-only, indexed by call number.
//!   * `totals`   — number of calls and total volume, readable by anyone.
//!   * `set_splits`/`distribution` — revenue split in basis points (e.g. 70% operator, 30% data partner).
//!   * `withdraw` — admin moves USDC held by the contract to the split recipients.

#![no_std]

use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Symbol, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Split {
    pub recipient: Address,
    /// Share in basis points of 10,000 (e.g. 7000 = 70%).
    pub bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallRecord {
    pub payer: Address,
    pub operator: Address,
    pub resource: Symbol,
    /// Amount in the token's smallest unit (USDC has 7 decimals on Stellar).
    pub amount: i128,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Token,
    Splits,
    CallCount,
    TotalAmount,
    Call(u32),
}

/// Emitted for every recorded call, so an indexer can rebuild revenue per resource and per payer.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallRecorded {
    #[topic]
    pub payer: Address,
    #[topic]
    pub resource: Symbol,
    pub index: u32,
    pub amount: i128,
}

/// Emitted when revenue is distributed to the split recipients.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    pub amount: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    InvalidSplit = 4,
    InvalidAmount = 5,
    NotFound = 6,
}

const BPS_DENOMINATOR: u32 = 10_000;

#[contract]
pub struct RevenueLedger;

#[contractimpl]
impl RevenueLedger {
    /// One-time setup: who administers the ledger, which token it settles in, and how revenue splits.
    pub fn initialize(env: Env, admin: Address, token: Address, splits: Vec<Split>) -> Result<(), Error> {
        admin.require_auth();
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }
        validate_splits(&splits)?;

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Splits, &splits);
        env.storage().instance().set(&DataKey::CallCount, &0u32);
        env.storage().instance().set(&DataKey::TotalAmount, &0i128);
        env.storage().instance().extend_ttl(17_280, 518_400);
        Ok(())
    }

    /// Record one settled API call. Callable by the configured operator only.
    pub fn record(
        env: Env,
        operator: Address,
        payer: Address,
        resource: Symbol,
        amount: i128,
    ) -> Result<u32, Error> {
        if !env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::NotInitialized);
        }
        operator.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let count: u32 = env.storage().instance().get(&DataKey::CallCount).unwrap_or(0);
        let index = count + 1;
        let record = CallRecord {
            payer: payer.clone(),
            operator: operator.clone(),
            resource: resource.clone(),
            amount,
            ledger: env.ledger().sequence(),
        };
        env.storage().persistent().set(&DataKey::Call(index), &record);
        env.storage().persistent().extend_ttl(&DataKey::Call(index), 17_280, 518_400);

        let total: i128 = env.storage().instance().get(&DataKey::TotalAmount).unwrap_or(0);
        env.storage().instance().set(&DataKey::CallCount, &index);
        env.storage().instance().set(&DataKey::TotalAmount, &(total + amount));
        env.storage().instance().extend_ttl(17_280, 518_400);

        CallRecorded { payer, resource, index, amount }.publish(&env);
        Ok(index)
    }

    /// (number of calls, total settled amount)
    pub fn totals(env: Env) -> (u32, i128) {
        (
            env.storage().instance().get(&DataKey::CallCount).unwrap_or(0),
            env.storage().instance().get(&DataKey::TotalAmount).unwrap_or(0),
        )
    }

    pub fn get_call(env: Env, index: u32) -> Result<CallRecord, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Call(index))
            .ok_or(Error::NotFound)
    }

    pub fn splits(env: Env) -> Vec<Split> {
        env.storage().instance().get(&DataKey::Splits).unwrap_or(Vec::new(&env))
    }

    pub fn set_splits(env: Env, admin: Address, splits: Vec<Split>) -> Result<(), Error> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        validate_splits(&splits)?;
        env.storage().instance().set(&DataKey::Splits, &splits);
        env.storage().instance().extend_ttl(17_280, 518_400);
        Ok(())
    }

    /// How `amount` would be divided right now (pure read, no transfer).
    pub fn distribution(env: Env, amount: i128) -> Vec<(Address, i128)> {
        let splits = Self::splits(env.clone());
        split_amount(&env, &splits, amount)
    }

    /// Move `amount` of the configured token from this contract to the split recipients.
    pub fn withdraw(env: Env, admin: Address, amount: i128) -> Result<Vec<(Address, i128)>, Error> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let token_address: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        let splits = Self::splits(env.clone());
        let shares = split_amount(&env, &splits, amount);
        let token = token::Client::new(&env, &token_address);

        for (recipient, share) in shares.iter() {
            if share > 0 {
                token.transfer(&env.current_contract_address(), &recipient, &share);
            }
        }
        Withdrawn { amount }.publish(&env);
        Ok(shares)
    }

    fn require_admin(env: &Env, admin: &Address) -> Result<(), Error> {
        let stored: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        if &stored != admin {
            return Err(Error::Unauthorized);
        }
        Ok(())
    }
}

fn validate_splits(splits: &Vec<Split>) -> Result<(), Error> {
    if splits.is_empty() {
        return Err(Error::InvalidSplit);
    }
    let mut total: u32 = 0;
    for split in splits.iter() {
        if split.bps == 0 || split.bps > BPS_DENOMINATOR {
            return Err(Error::InvalidSplit);
        }
        total = total.saturating_add(split.bps);
    }
    if total > BPS_DENOMINATOR {
        return Err(Error::InvalidSplit);
    }
    Ok(())
}

/// Integer split in basis points. The rounding remainder goes to the last recipient,
/// so the shares always sum to exactly `amount`.
fn split_amount(env: &Env, splits: &Vec<Split>, amount: i128) -> Vec<(Address, i128)> {
    let mut result = Vec::new(env);
    if amount <= 0 {
        return result;
    }
    let count = splits.len();
    let mut allocated: i128 = 0;
    for (index, split) in splits.iter().enumerate() {
        let share = if (index as u32) + 1 == count {
            amount - allocated
        } else {
            amount * (split.bps as i128) / (BPS_DENOMINATOR as i128)
        };
        allocated += share;
        result.push_back((split.recipient, share));
    }
    result
}

#[cfg(test)]
mod test;
