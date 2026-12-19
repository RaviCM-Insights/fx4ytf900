from openai import OpenAI

client = OpenAI(
    api_key="" ,
    base_url="https://api.iteracompute.com/v1"
)

response = client.chat.completions.create(
    model="qwen/qwen3.8-27b",
    messages=[
        {"role": "user", "content": "how to your work and which model you."}
    ],
    max_tokens=500,
)

print(response.choices[0].message.content)
print("Token usage:", response.usage)
