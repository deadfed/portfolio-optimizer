# Optimal portfolio calculator

Pick the assets you are interested in, say what you want from them, and get the
portfolio weights that modern portfolio theory recommends.

**[Try it in your browser](https://deadfed.github.io/portfolio-optimizer/)**. No install, no sign-up, nothing leaves your device.

![The calculator](docs/screenshot.png)

## What it does

1. **You choose assets.** About 7,200 are built in: every company in the
   S&P 500, Dow Jones, Nasdaq 100, Nasdaq Composite, Russell 2000, FTSE 100, FTSE 250, DAX,
   CAC 40, Euro Stoxx 50, Nikkei 225, Hang Seng, Shanghai Composite and
   S&P/ASX 200 that has at least two years of history, the indexes
   themselves, and funds for shares, sectors, bonds, commodities and crypto.
   Anything else (a fund, a flat, a private holding) can be added by pasting a
   table of its prices.
2. **You set the assumptions.** Currency, how much history to use, the
   risk-free rate, and how expected returns and co-movement are estimated.
3. **You choose a goal.** Best return for the risk taken, lowest risk, a target
   return, a risk limit, or risk spread evenly. Plus a minimum and maximum
   weight per asset.

It answers with the weights and the amounts to invest, where the portfolio's
risk comes from, the efficient frontier, how much to keep in cash for your
risk tolerance, how the portfolio would have done, and how the assets move
together.

## The finance behind it

**Mean-variance optimisation (Markowitz, 1952).** A portfolio's expected return
is the weighted average of its assets' returns, `μ'w`. Its variance is `w'Σw`,
which is less than the weighted average of the assets' variances whenever they
do not move in step. That gap is diversification. The efficient frontier is
the set of portfolios with the highest return for each level of risk.

**Every goal is a point on one line.** The solver minimises `½ w'Σw − λ μ'w`
subject to the weights summing to 100% and staying within the limits. `λ` is
risk tolerance: 0 gives the minimum-variance portfolio, a large value gives
the maximum-return one, and sweeping it draws the frontier.

| Goal | How it is found |
| --- | --- |
| Lowest risk | `λ = 0` |
| Reach a return / stay within a risk limit | bisection on `λ` |
| Best return for the risk (maximum Sharpe ratio) | scan along the frontier, then golden-section search |
| Risk parity | each asset contributes the same share of variance (Spinu, 2013) |

**Cash and the capital market line (Tobin, 1958).** Mixing cash with the
maximum-Sharpe portfolio beats every other mix of cash and risky assets. How
much to hold of it follows from risk aversion `A`:
`share = (μ − rf) / (A σ²)`.

**Estimation error is the real problem.** Optimisers treat their inputs as
facts and bet heavily on whatever looked best in the sample. Two standard
remedies are switched on by default:

- *Bayes-Stein expected returns (Jorion, 1986)*: each asset's average return is
  pulled towards a common value, the return of the minimum-variance portfolio.
  The noisier the history, the harder the pull.
- *Ledoit-Wolf covariance (2004)*: the sample covariance matrix is blended with
  a calmer one in which every pair of assets has the same correlation. The
  blend is chosen from the data.

A third option for returns is **CAPM**: `rf + β × market premium`, which ignores
past performance and pays only for market risk. You can also type in your own
expected return for any asset.

## How it is built

A static page: plain JavaScript modules, no framework, no build step, no
server. That is why GitHub Pages can host it for free.

```
docs/               the site
  js/optimizer.js   the quadratic-programme solver and everything built on it
  js/stats.js       returns, covariance, Ledoit-Wolf, Bayes-Stein, CAPM
  js/data.js        price history, currency conversion, CSV import
  js/charts.js      SVG charts, written by hand
  js/app.js         the page: inputs in, results out
  data/             the asset list, month-end prices, and price chunks
data-src/           hand-picked funds and the members of each index
scripts/            price download, index members, local server, test references
tests/              34 tests
```

- **The solver** is a primal active-set method for the quadratic programme
  above, about 100 lines. It guesses which assets sit on a limit, solves the
  rest exactly as a linear system, and corrects the guess until no change helps.
- **Price data** is month-end adjusted closes from Yahoo Finance, from 2010.
  A browser cannot fetch them directly (Yahoo blocks cross-site requests), so
  a scheduled GitHub Action downloads them once a month and commits the files
  the page reads. Yahoo's data is offered for personal use; this project is a
  non-commercial demonstration and the data is not its own.
- **Loading on demand.** Prices for 7,100 companies come to about 8 MB, too
  much to send to every visitor. The page loads the asset list and the funds
  up front, and fetches a company's prices (in files of 150 companies) only
  when it is picked.
- **Index members** are refreshed by the same monthly job. They come from
  Wikipedia's index articles, Nasdaq's symbol directory, a community-kept
  Russell 2000 list, and a scan of Shanghai's code ranges
  (`scripts/build_members.py` and `fetch-prices.mjs --discover-shanghai`).
  If a source fails, last month's list is kept. Companies listed for under
  two years are left out.
- **Currencies**: every asset is converted into the currency you choose using
  month-end exchange rates, so a euro investor sees dollar assets with the
  currency risk included.

## Is it right?

The solver is written from scratch, so the tests compare it with SciPy's
optimiser on 40 random problems (long-only, capped, with short selling, with
minimum weights) for minimum variance, the core quadratic programme, maximum
Sharpe ratio and target return. The Ledoit-Wolf estimate is checked against a
NumPy port of the authors' published code. Closed-form answers cover the
simple cases.

```
npm test
```

## Run it locally

Needs Node 20 or newer. There are no dependencies to install.

```
npm start             # serves the page at http://localhost:8000
npm test              # runs the tests
npm run update-data   # downloads fresh prices
```

## Limits

- Expected returns come from the past or from a simple model. Treat the output
  as "what these assumptions imply", not as a forecast.
- Risk is measured as volatility. Crashes are more frequent than that measure
  suggests, most of all for crypto.
- One period, no trading costs, no taxes, no minimum trade sizes.
- The history chart uses the same period the weights were fitted on, so it
  flatters the result.
- Assets you add yourself are taken to be in the chosen currency.
- Stock indexes are price indexes: they leave out dividends (the DAX is the
  exception), so their returns look 1.5 to 4 points a year lower than a fund
  tracking the same index.

This is a teaching tool, not investment advice.

## Possible next steps

- Look up any ticker live, using a visitor's own free market-data key.
- Black-Litterman: blend market-implied returns with a view and a confidence.
- An out-of-sample test: fit on one period, measure on the next.
- Limits per asset class, such as "no more than 10% crypto".

## References

- Markowitz, H. (1952). Portfolio Selection. *Journal of Finance*.
- Tobin, J. (1958). Liquidity Preference as Behavior Towards Risk. *Review of Economic Studies*.
- Sharpe, W. (1964). Capital Asset Prices. *Journal of Finance*.
- Jorion, P. (1986). Bayes-Stein Estimation for Portfolio Analysis. *Journal of Financial and Quantitative Analysis*.
- Ledoit, O. and Wolf, M. (2004). Honey, I Shrunk the Sample Covariance Matrix. *Journal of Portfolio Management*.
- Spinu, F. (2013). An Algorithm for Computing Risk Parity Weights. *SSRN*.

## Licence

MIT
