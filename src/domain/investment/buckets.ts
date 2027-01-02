import type { Month } from '../../lib/month'
import type { Account } from '../model'

export interface InvestmentBuckets {
  fundsValue: number
  cryptoValue: number
}

type InvestmentAsset = Pick<Account, 'id' | 'name'>

export function getInvestmentBuckets(
  assets: readonly InvestmentAsset[],
  month: Month,
  getInvestmentValue: (assetId: string, month: Month) => number,
): InvestmentBuckets {
  return {
    fundsValue: sumMatchingAssets(assets, /fond|index/i, month, getInvestmentValue),
    cryptoValue: sumMatchingAssets(assets, /crypto|btc|eth/i, month, getInvestmentValue),
  }
}

function sumMatchingAssets(
  assets: readonly InvestmentAsset[],
  namePattern: RegExp,
  month: Month,
  getInvestmentValue: (assetId: string, month: Month) => number,
): number {
  return assets
    .filter((asset) => namePattern.test(asset.name))
    .reduce((sum, asset) => sum + getInvestmentValue(asset.id, month), 0)
}
