import marimo

__generated_with = "0.25.2"
app = marimo.App()


@app.cell(hide_code=True)
def _():
    import altair as alt
    import marimo as mo

    mo.md(r"""
    # Coffee shop model

    Simulate 30 days of sales at ¥28 per cup. Each cup costs ¥9 to make.
    """)
    return alt, mo


@app.cell
def _(mo):
    goal = mo.ui.slider(1200, 3200, step=100, value=2000, label="Daily sales target (¥)")
    goal
    return (goal,)


@app.cell
def _(goal):
    cups = [48 + (day * 17) % 53 for day in range(1, 31)]
    sales = [count * 28 for count in cups]
    profit = sum(sales) - sum(cups) * 9 - 22500
    hits = sum(amount >= goal.value for amount in sales)
    return hits, profit, sales


@app.cell
def _(hits, mo, profit):
    mo.md(f"""
    ## {hits} days on target · ¥{profit:,} profit
    """)
    return


@app.cell(hide_code=True)
def _(alt, goal, sales):
    _rows = [{"Day": day, "Sales": amount, "Target": goal.value}
             for day, amount in enumerate(sales, 1)]
    _chart = alt.Chart(alt.Data(values=_rows)).properties(width=510, height=210)
    _bars = _chart.mark_bar(cornerRadiusTopLeft=3, cornerRadiusTopRight=3).encode(
        x=alt.X("Day:O", axis=alt.Axis(labelAngle=0, title="Day of June")),
        y=alt.Y("Sales:Q", title="Sales (¥)"),
        color=alt.condition("datum.Sales >= datum.Target", alt.value("#208b80"), alt.value("#aab9c5")),
        tooltip=["Day:O", "Sales:Q"],
    )
    _line = _chart.mark_rule(color="#d08742", strokeDash=[5, 4], strokeWidth=2).encode(y="Target:Q")
    (_bars + _line).configure_view(stroke=None)
    return


if __name__ == "__main__":
    app.run()
