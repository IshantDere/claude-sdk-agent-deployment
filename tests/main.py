"""FastAPI Application"""

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(
    title="My FastAPI App",
    description="A simple FastAPI application",
    version="0.1.0",
)


class Item(BaseModel):
    name: str
    description: str | None = None
    price: float | None = None


class ItemResponse(BaseModel):
    id: int
    name: str
    description: str | None = None
    price: float | None = None


# In-memory storage for demo purposes
items: dict[int, dict] = {}
next_id = 1


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


@app.get("/items", response_model=list[ItemResponse])
async def list_items():
    return [{"id": item_id, **item} for item_id, item in items.items()]


@app.get("/items/{item_id}", response_model=ItemResponse)
async def get_item(item_id: int):
    if item_id not in items:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"id": item_id, **items[item_id]}


@app.post("/items", response_model=ItemResponse, status_code=201)
async def create_item(item: Item):
    global next_id
    item_data = item.model_dump()
    items[next_id] = item_data
    response = {"id": next_id, **item_data}
    next_id += 1
    return response


@app.put("/items/{item_id}", response_model=ItemResponse)
async def update_item(item_id: int, item: Item):
    if item_id not in items:
        raise HTTPException(status_code=404, detail="Item not found")
    items[item_id] = item.model_dump()
    return {"id": item_id, **items[item_id]}


@app.delete("/items/{item_id}")
async def delete_item(item_id: int):
    if item_id not in items:
        raise HTTPException(status_code=404, detail="Item not found")
    del items[item_id]
    return {"detail": "Item deleted"}
