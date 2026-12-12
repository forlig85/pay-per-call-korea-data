#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol, Vec,
};

fn setup(env: &Env) -> (RevenueLedgerClient<'_>, Address, Address, Address, Address, Address) {
    let admin = Address::generate(env);
    let operator = Address::generate(env);
    let partner = Address::generate(env);
    let payer = Address::generate(env);

    let token_admin = Address::generate(env);
    let token_address = env.register_stellar_asset_contract_v2(token_admin.clone()).address();

    let contract_id = env.register(RevenueLedger, ());
    let client = RevenueLedgerClient::new(env, &contract_id);

    let mut splits = Vec::new(env);
    splits.push_back(Split { recipient: operator.clone(), bps: 7000 });
    splits.push_back(Split { recipient: partner.clone(), bps: 3000 });
    client.initialize(&admin, &token_address, &splits);

    (client, admin, operator, partner, payer, token_address)
}

#[test]
fn initialize_once_only() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _, _, token_address) = setup(&env);
    let splits = client.splits();
    assert_eq!(splits.len(), 2);

    let again = client.try_initialize(&admin, &token_address, &splits);
    assert!(again.is_err());
}

#[test]
fn rejects_bad_splits() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_address = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let contract_id = env.register(RevenueLedger, ());
    let client = RevenueLedgerClient::new(&env, &contract_id);

    // empty
    let empty: Vec<Split> = Vec::new(&env);
    assert!(client.try_initialize(&admin, &token_address, &empty).is_err());

    // over 100% in total
    let mut over = Vec::new(&env);
    over.push_back(Split { recipient: Address::generate(&env), bps: 6000 });
    over.push_back(Split { recipient: Address::generate(&env), bps: 6000 });
    assert!(client.try_initialize(&admin, &token_address, &over).is_err());
}

#[test]
fn records_calls_and_totals() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, operator, _, payer, _) = setup(&env);

    let index_one = client.record(&operator, &payer, &Symbol::new(&env, "bizdays"), &5_000);
    let index_two = client.record(&operator, &payer, &Symbol::new(&env, "withhold"), &10_000);
    assert_eq!(index_one, 1);
    assert_eq!(index_two, 2);

    let (count, total) = client.totals();
    assert_eq!(count, 2);
    assert_eq!(total, 15_000);

    let record = client.get_call(&1);
    assert_eq!(record.amount, 5_000);
    assert_eq!(record.resource, Symbol::new(&env, "bizdays"));
    assert_eq!(record.payer, payer);
}

#[test]
fn record_requires_positive_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, operator, _, payer, _) = setup(&env);
    let result = client.try_record(&operator, &payer, &Symbol::new(&env, "x"), &0);
    assert!(result.is_err());
}

#[test]
fn distribution_sums_to_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, _, _, _, _) = setup(&env);

    let shares = client.distribution(&9_999);
    assert_eq!(shares.len(), 2);
    let total: i128 = shares.iter().map(|(_, amount)| amount).sum();
    assert_eq!(total, 9_999);
    // 70/30 with the rounding remainder on the last share
    assert_eq!(shares.get(0).unwrap().1, 6_999);
    assert_eq!(shares.get(1).unwrap().1, 3_000);
}

#[test]
fn withdraw_moves_token_to_recipients() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, operator, partner, _, token_address) = setup(&env);

    let contract_id = client.address.clone();
    let asset_admin = StellarAssetClient::new(&env, &token_address);
    asset_admin.mint(&contract_id, &1_000_000);

    let shares = client.withdraw(&admin, &1_000_000);
    assert_eq!(shares.len(), 2);

    let token = TokenClient::new(&env, &token_address);
    assert_eq!(token.balance(&operator), 700_000);
    assert_eq!(token.balance(&partner), 300_000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn ledger_sequence_is_recorded() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(1234);
    let (client, _, operator, _, payer, _) = setup(&env);
    client.record(&operator, &payer, &Symbol::new(&env, "addr"), &1);
    assert_eq!(client.get_call(&1).ledger, 1234);
}
